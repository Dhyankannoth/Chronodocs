import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import DocSection, Document, SectionChunk
from app.rag.embeddings import FakeEmbeddingProvider
from app.rag.retrieval import build_or_tsquery_text, fuse_rrf, search_sections


def test_build_or_tsquery_text_preserves_snake_case_phrases_and_escapes_syntax():
    q = "POST /projects/{project_id}/documents/import MAX_IMPORT_FILE_BYTES ! & | ( ) : '"
    tsq = build_or_tsquery_text(q)

    assert " | " in tsq
    assert "max <-> import <-> file <-> bytes" in tsq
    assert "!" not in tsq
    assert "'" not in tsq
    assert "(" not in tsq
    assert ")" not in tsq

    assert build_or_tsquery_text("   !!!   ") == ""


def test_fuse_rrf_boosts_dual_leg_hits_deterministically():
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    fused = fuse_rrf([a, b], [c, a], k=60)

    scores = dict(fused)
    assert fused[0][0] == a
    assert abs(scores[a] - (1 / 61 + 1 / 62)) < 1e-9
    assert abs(scores[b] - (1 / 62)) < 1e-9
    assert abs(scores[c] - (1 / 61)) < 1e-9


async def test_filtered_hnsw_iterative_scan_survives_50_closer_decoy_vectors_in_other_project(
    db_session: AsyncSession, make_user, make_project
):
    alice = await make_user("rag_hnsw_alice@example.com")
    bob = await make_user("rag_hnsw_bob@example.com")
    proj_a = await make_project(alice, name="Alice Target")
    proj_b = await make_project(bob, name="Bob Decoys")

    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    query = "optimistic locking expected_version check"
    q_vec = await provider.embed_query(query)

    # Bob has 50 chunks with the EXACT same vector as the query (distance = 0)
    doc_b = Document(project_id=proj_b.id, title="Decoy Doc", slug="decoy-doc")
    db_session.add(doc_b)
    await db_session.flush()
    for i in range(50):
        sec_b = DocSection(
            document_id=doc_b.id,
            project_id=proj_b.id,
            heading=f"Decoy {i}",
            position=(i + 1) * 100,
            content=f"Decoy {i} content",
        )
        db_session.add(sec_b)
        await db_session.flush()
        db_session.add(
            SectionChunk(
                section_id=sec_b.id,
                project_id=proj_b.id,
                chunk_index=0,
                chunk_text=f"Decoy {i} unrelated text",
                embedding=q_vec,
                model_name="gemini-embedding-001",
            )
        )

    # Alice has 3 valid sections with slightly different vectors
    doc_a = Document(project_id=proj_a.id, title="API", slug="api")
    db_session.add(doc_a)
    await db_session.flush()
    alice_sec_ids: set[uuid.UUID] = set()
    for i, text_val in enumerate(
        [
            "Optimistic locking uses expected_version on section edits.",
            "Conflict responses return HTTP 409 with latest content.",
            "Pending update approvals check base_version before writing.",
        ]
    ):
        sec_a = DocSection(
            document_id=doc_a.id,
            project_id=proj_a.id,
            heading=f"Alice Sec {i}",
            position=(i + 1) * 100,
            content=text_val,
        )
        db_session.add(sec_a)
        await db_session.flush()
        alice_sec_ids.add(sec_a.id)
        vec_a = (await provider.embed_documents([text_val]))[0]
        db_session.add(
            SectionChunk(
                section_id=sec_a.id,
                project_id=proj_a.id,
                chunk_index=0,
                chunk_text=f"Document: API | Section: Alice Sec {i}\n\n{text_val}",
                embedding=vec_a,
                model_name="gemini-embedding-001",
            )
        )
    await db_session.commit()

    hits = await search_sections(db_session, proj_a.id, query, provider=provider, limit=3)
    assert len(hits) == 3
    assert {h.section_id for h in hits} == alice_sec_ids


async def test_hybrid_search_matches_exact_symbols_on_partial_multi_term_queries_and_groups_by_section(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("rag_hybrid@example.com")
    proj = await make_project(owner, name="Hybrid Proj")
    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")

    doc = Document(project_id=proj.id, title="Import Spec", slug="import-spec")
    db_session.add(doc)
    await db_session.flush()

    sec_import = DocSection(
        document_id=doc.id,
        project_id=proj.id,
        heading="Upload Limits",
        position=100,
        content="MAX_IMPORT_FILE_BYTES enforces a 2 MB streaming upload cap.",
    )
    sec_other = DocSection(
        document_id=doc.id,
        project_id=proj.id,
        heading="Colors",
        position=200,
        content="Brand palette uses slate and indigo tokens.",
    )
    db_session.add_all([sec_import, sec_other])
    await db_session.flush()

    # Add 2 chunks to sec_import so we can confirm grouping deduplicates to 1 parent hit
    chunk_texts = [
        "Document: Import Spec | Section: Upload Limits\n\nMAX_IMPORT_FILE_BYTES enforces a 2 MB streaming upload cap.",
        "Document: Import Spec | Section: Upload Limits\n\nRejects files over MAX_IMPORT_FILE_BYTES with HTTP 413.",
    ]
    vecs = await provider.embed_documents(chunk_texts)
    for idx, (ct, vec) in enumerate(zip(chunk_texts, vecs)):
        db_session.add(
            SectionChunk(
                section_id=sec_import.id,
                project_id=proj.id,
                chunk_index=idx,
                chunk_text=ct,
                embedding=vec,
                model_name="gemini-embedding-001",
            )
        )
    other_text = "Document: Import Spec | Section: Colors\n\nBrand palette uses slate and indigo tokens."
    db_session.add(
        SectionChunk(
            section_id=sec_other.id,
            project_id=proj.id,
            chunk_index=0,
            chunk_text=other_text,
            embedding=(await provider.embed_documents([other_text]))[0],
            model_name="gemini-embedding-001",
        )
    )
    await db_session.commit()

    # Partial multi-term query where strict AND ('websearch_to_tsquery') would fail on 'nonexistenttoken'
    hits = await search_sections(
        db_session,
        proj.id,
        "MAX_IMPORT_FILE_BYTES nonexistenttoken",
        provider=provider,
        limit=5,
    )
    assert hits
    assert hits[0].section_id == sec_import.id
    assert hits[0].content == sec_import.content
    assert hits[0].document_title == "Import Spec"
    # Deduplicated: sec_import appears only once
    assert [h.section_id for h in hits].count(sec_import.id) == 1


async def test_search_isolates_by_model_name(db_session: AsyncSession, make_user, make_project):
    owner = await make_user("rag_model@example.com")
    proj = await make_project(owner, name="Model Proj")
    active_provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")

    doc = Document(project_id=proj.id, title="Doc", slug="doc")
    db_session.add(doc)
    await db_session.flush()
    sec = DocSection(
        document_id=doc.id,
        project_id=proj.id,
        heading="Old Vector",
        position=100,
        content="Totally different embedding space",
    )
    db_session.add(sec)
    await db_session.flush()

    q_vec = await active_provider.embed_query("completely unrelated alpha")
    db_session.add(
        SectionChunk(
            section_id=sec.id,
            project_id=proj.id,
            chunk_index=0,
            chunk_text="Document: Doc | Section: Old Vector\n\nTotally different embedding space",
            embedding=q_vec,
            model_name="legacy-model-v0",
        )
    )
    await db_session.commit()

    hits = await search_sections(
        db_session,
        proj.id,
        "completely unrelated alpha",
        provider=active_provider,
        limit=5,
    )
    assert hits == []


async def test_search_filters_by_sync_mode_auto_and_min_score(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("rag_sync@example.com")
    proj = await make_project(owner, name="Sync Filter")
    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")

    doc = Document(project_id=proj.id, title="Sync", slug="sync")
    db_session.add(doc)
    await db_session.flush()

    sec_auto = DocSection(
        document_id=doc.id,
        project_id=proj.id,
        heading="Auto API",
        position=100,
        content="Webhook sync updates this auto section.",
        sync_mode="auto",
    )
    sec_manual = DocSection(
        document_id=doc.id,
        project_id=proj.id,
        heading="Manual API",
        position=200,
        content="Webhook sync must skip this manual section.",
        sync_mode="manual",
    )
    db_session.add_all([sec_auto, sec_manual])
    await db_session.flush()

    for sec in (sec_auto, sec_manual):
        ct = f"Document: Sync | Section: {sec.heading}\n\n{sec.content}"
        db_session.add(
            SectionChunk(
                section_id=sec.id,
                project_id=proj.id,
                chunk_index=0,
                chunk_text=ct,
                embedding=(await provider.embed_documents([ct]))[0],
                model_name="gemini-embedding-001",
            )
        )
    await db_session.commit()

    auto_hits = await search_sections(
        db_session,
        proj.id,
        "webhook sync section",
        provider=provider,
        sync_mode="auto",
        limit=5,
    )
    assert [h.section_id for h in auto_hits] == [sec_auto.id]

    filtered_out = await search_sections(
        db_session,
        proj.id,
        "webhook sync section",
        provider=provider,
        min_score=999.0,
        limit=5,
    )
    assert filtered_out == []

