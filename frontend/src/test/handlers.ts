import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { API_URL } from "../api/client";
import {
  TEST_COLLABORATORS,
  TEST_DOC_LIST_ITEM,
  TEST_DOC_WITH_SECTIONS,
  TEST_JOB,
  TEST_PENDING_UPDATE,
  TEST_PROJECT,
  TEST_PROJECT_LIST_ITEM,
  TEST_REVISIONS,
  TEST_SEARCH_HITS,
  TEST_SECTION_1,
  TEST_USER,
} from "./fixtures";

export const defaultHandlers = [
  http.get(`${API_URL}/auth/me`, () => HttpResponse.json(TEST_USER)),
  http.post(`${API_URL}/auth/logout`, () => new HttpResponse(null, { status: 204 })),

  http.get(`${API_URL}/projects`, () => HttpResponse.json([TEST_PROJECT_LIST_ITEM])),
  http.post(`${API_URL}/projects/inspect-repo`, async ({ request }) => {
    const body = (await request.json()) as {
      github_repo_url: string;
      default_branch?: string | null;
    };
    return HttpResponse.json({
      repo_url: body.github_repo_url,
      default_branch: body.default_branch || "main",
      commit_sha: "abc123def4567890abc123def4567890abc123de",
      has_existing_docs: false,
      doc_files: [],
      total_doc_files: 0,
    });
  }),
  http.post(`${API_URL}/projects/:projectId/documents/import-from-github`, () =>
    HttpResponse.json([TEST_DOC_WITH_SECTIONS], { status: 201 }),
  ),
  http.post(`${API_URL}/projects`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        ...TEST_PROJECT,
        id: "new-project-id",
        name: String(body.name ?? "Untitled"),
        github_repo_url: (body.github_repo_url as string | null) ?? null,
        default_branch: String(body.default_branch ?? "main"),
        collaborator_count: 1,
      },
      { status: 201 },
    );
  }),
  http.get(`${API_URL}/projects/:projectId`, () => HttpResponse.json(TEST_PROJECT)),
  http.patch(`${API_URL}/projects/:projectId`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({ ...TEST_PROJECT, ...body });
  }),
  http.delete(`${API_URL}/projects/:projectId`, () => new HttpResponse(null, { status: 204 })),

  http.get(`${API_URL}/projects/:projectId/collaborators`, () =>
    HttpResponse.json(TEST_COLLABORATORS),
  ),
  http.patch(`${API_URL}/projects/:projectId/collaborators/:userId`, async ({ params, request }) => {
    const body = (await request.json()) as { role: "editor" | "viewer" };
    const found = TEST_COLLABORATORS.find((c) => c.user_id === params.userId) ?? TEST_COLLABORATORS[1];
    return HttpResponse.json({ ...found, role: body.role });
  }),
  http.delete(`${API_URL}/projects/:projectId/collaborators/:userId`, () =>
    new HttpResponse(null, { status: 204 }),
  ),
  http.post(`${API_URL}/projects/:projectId/transfer-ownership`, async ({ request }) => {
    const body = (await request.json()) as { new_owner_id: string };
    const found = TEST_COLLABORATORS.find((c) => c.user_id === body.new_owner_id) ?? TEST_COLLABORATORS[1];
    return HttpResponse.json({ ...found, role: "owner" });
  }),

  http.get(`${API_URL}/projects/:projectId/documents`, () =>
    HttpResponse.json([TEST_DOC_LIST_ITEM]),
  ),
  http.post(`${API_URL}/projects/:projectId/documents`, async ({ request }) => {
    const body = (await request.json()) as { title: string; slug?: string };
    return HttpResponse.json(
      {
        id: "new-doc-id",
        project_id: TEST_PROJECT.id,
        title: body.title,
        slug: body.slug ?? body.title.toLowerCase().replace(/\s+/g, "-"),
        created_at: "2026-12-25T00:00:00Z",
      },
      { status: 201 },
    );
  }),
  http.post(`${API_URL}/projects/:projectId/documents/import`, () =>
    HttpResponse.json([TEST_DOC_WITH_SECTIONS], { status: 201 }),
  ),
  http.get(`${API_URL}/projects/:projectId/documents/:docId`, () =>
    HttpResponse.json(TEST_DOC_WITH_SECTIONS),
  ),
  http.patch(`${API_URL}/projects/:projectId/documents/:docId`, async ({ request }) => {
    const body = (await request.json()) as { title?: string; slug?: string };
    return HttpResponse.json({
      id: TEST_DOC_WITH_SECTIONS.id,
      project_id: TEST_DOC_WITH_SECTIONS.project_id,
      title: body.title ?? TEST_DOC_WITH_SECTIONS.title,
      slug: body.slug ?? TEST_DOC_WITH_SECTIONS.slug,
      created_at: TEST_DOC_WITH_SECTIONS.created_at,
    });
  }),
  http.delete(`${API_URL}/projects/:projectId/documents/:docId`, () =>
    new HttpResponse(null, { status: 204 }),
  ),
  http.post(`${API_URL}/projects/:projectId/documents/:docId/sections`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        ...TEST_SECTION_1,
        id: "new-section-id",
        heading: String(body.heading ?? "New section"),
        heading_level: Number(body.heading_level ?? 2),
        content: String(body.content ?? ""),
        sync_mode: (body.sync_mode as "auto" | "manual") ?? "auto",
        position: Number(body.position ?? 2),
        version: 1,
      },
      { status: 201 },
    );
  }),
  http.patch(`${API_URL}/projects/:projectId/sections/:sectionId`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      ...TEST_SECTION_1,
      ...body,
      version: TEST_SECTION_1.version + (body.content !== undefined ? 1 : 0),
    });
  }),
  http.delete(`${API_URL}/projects/:projectId/sections/:sectionId`, () =>
    new HttpResponse(null, { status: 204 }),
  ),
  http.get(`${API_URL}/projects/:projectId/sections/:sectionId/revisions`, () =>
    HttpResponse.json(TEST_REVISIONS),
  ),
  http.post(
    `${API_URL}/projects/:projectId/sections/:sectionId/revisions/:revisionId/restore`,
    () =>
      HttpResponse.json({
        ...TEST_SECTION_1,
        content: TEST_REVISIONS[0].content,
        version: TEST_SECTION_1.version + 1,
      }),
  ),

  http.get(`${API_URL}/projects/:projectId/pending-updates`, ({ request }) => {
    const status = new URL(request.url).searchParams.get("status");
    if (status && status !== TEST_PENDING_UPDATE.status) {
      return HttpResponse.json([]);
    }
    return HttpResponse.json([TEST_PENDING_UPDATE]);
  }),
  http.post(`${API_URL}/projects/:projectId/pending-updates/:updateId/approve`, () =>
    HttpResponse.json({
      ...TEST_PENDING_UPDATE,
      status: "approved",
      reviewed_by: TEST_USER.id,
      reviewed_at: "2026-12-25T05:00:00Z",
    }),
  ),
  http.post(`${API_URL}/projects/:projectId/pending-updates/:updateId/reject`, () =>
    HttpResponse.json({
      ...TEST_PENDING_UPDATE,
      status: "rejected",
      reviewed_by: TEST_USER.id,
      reviewed_at: "2026-12-25T05:00:00Z",
    }),
  ),

  http.get(`${API_URL}/projects/:projectId/search`, () =>
    HttpResponse.json(TEST_SEARCH_HITS),
  ),
  http.post(`${API_URL}/projects/:projectId/reindex`, ({ params }) =>
    HttpResponse.json(
      { status: "accepted", project_id: params.projectId },
      { status: 202 },
    ),
  ),

  http.post(`${API_URL}/projects/:projectId/generate`, () =>
    HttpResponse.json(
      { job_id: TEST_JOB.id, status: "queued", reserved_tokens: 4000 },
      { status: 202 },
    ),
  ),
  http.get(`${API_URL}/projects/:projectId/jobs`, () =>
    HttpResponse.json([TEST_JOB]),
  ),
  http.get(`${API_URL}/projects/:projectId/jobs/:jobId`, () =>
    HttpResponse.json(TEST_JOB),
  ),
  http.post(`${API_URL}/projects/:projectId/sections/:sectionId/regenerate`, () =>
    HttpResponse.json(TEST_PENDING_UPDATE, { status: 201 }),
  ),

  http.post(`${API_URL}/projects/:projectId/webhook-secret`, () =>
    HttpResponse.json({ webhook_secret: "whsec_ephemeral_test_secret_123456" }),
  ),
];

export const server = setupServer(...defaultHandlers);
