import uuid
from datetime import datetime, timezone

from app.db.models import GenerationJob, TokenUsageLog


async def test_usage_endpoints_require_authentication(db_session, auth_client_factory, make_user):
    import httpx
    from app.main import app

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as anon:
        assert (await anon.get("/usage/summary")).status_code == 401
        assert (await anon.get("/usage/activity")).status_code == 401


async def test_usage_summary_and_activity_reconcile_holds_deleted_projects_and_recommendations(
    db_session,
    auth_client_factory,
    make_user,
    make_project,
):
    owner = await make_user("usage-owner@test.chronodoc.local", "Usage Owner", token_balance=18000)
    other = await make_user("usage-other@test.chronodoc.local", "Other User", token_balance=50000)
    project = await make_project(owner, name="Atlas API")

    now = datetime.now(timezone.utc)
    # Signup grant of 50,000
    db_session.add(
        TokenUsageLog(
            user_id=owner.id,
            project_id=None,
            project_name_snapshot=None,
            tokens_delta=50000,
            action="signup_grant",
            prompt_tokens=0,
            completion_tokens=0,
            created_at=now,
        )
    )
    # Full gen hold + settle (actual spend = 4,000)
    db_session.add(
        TokenUsageLog(
            user_id=owner.id,
            project_id=project.id,
            project_name_snapshot="Atlas API",
            tokens_delta=-25000,
            action="full_gen_hold",
            model_name="gemini-2.5-flash-lite",
            prompt_tokens=0,
            completion_tokens=0,
            created_at=now,
        )
    )
    db_session.add(
        TokenUsageLog(
            user_id=owner.id,
            project_id=project.id,
            project_name_snapshot="Atlas API",
            tokens_delta=21000,
            action="full_gen_settle",
            model_name="gemini-2.5-flash-lite",
            prompt_tokens=2600,
            completion_tokens=1400,
            details={
                "summary": "Generated 2 docs from 4 files",
                "actual_total_tokens": 4000,
                "reserved_tokens": 25000,
                "commit_sha": "abc123def456",
                "items": [
                    {
                        "label": "Repository plan",
                        "kind": "plan",
                        "tokens": 600,
                        "files": [],
                    },
                    {
                        "label": "API Reference",
                        "kind": "document",
                        "tokens": 2400,
                        "files": ["backend/app/main.py", "backend/app/projects/router.py"],
                    },
                    {
                        "label": "Auth Overview",
                        "kind": "document",
                        "tokens": 1000,
                        "files": ["backend/app/auth/router.py"],
                    },
                ],
            },
            created_at=now,
        )
    )
    # Webhook sync spend on a DELETED project (actual spend = 3,000)
    db_session.add(
        TokenUsageLog(
            user_id=owner.id,
            project_id=None,
            project_name_snapshot="Legacy CLI",
            tokens_delta=3000,
            action="webhook_sync_settle",
            model_name="gemini-2.5-flash-lite",
            prompt_tokens=2000,
            completion_tokens=1000,
            details={
                "summary": "Webhook sync for commit 1234567 (1 section)",
                "actual_total_tokens": 3000,
                "reserved_tokens": 6000,
                "commit_sha": "1234567890ab",
                "items": [
                    {
                        "label": "CLI / Flags",
                        "kind": "section",
                        "tokens": 3000,
                        "files": ["cli/flags.py"],
                    }
                ],
            },
            created_at=now,
        )
    )
    # Zero-token failed refund should be excluded from activity and spend
    db_session.add(
        TokenUsageLog(
            user_id=owner.id,
            project_id=project.id,
            project_name_snapshot="Atlas API",
            tokens_delta=4000,
            action="section_regen_settle",
            model_name="gemini-2.5-flash-lite",
            prompt_tokens=0,
            completion_tokens=0,
            details={
                "summary": "Failed section refresh",
                "actual_total_tokens": 0,
                "reserved_tokens": 4000,
                "items": [],
            },
            created_at=now,
        )
    )
    # Active in-flight generation job holding 25,000 tokens
    db_session.add(
        GenerationJob(
            project_id=project.id,
            triggered_by=owner.id,
            job_type="full_gen",
            status="running",
            progress_pct=45,
            reserved_tokens=25000,
            settled_at=None,
        )
    )
    # Unrelated user spend should never leak
    db_session.add(
        TokenUsageLog(
            user_id=other.id,
            project_id=None,
            project_name_snapshot="Secret Project",
            tokens_delta=0,
            action="full_gen_settle",
            prompt_tokens=900,
            completion_tokens=100,
            details={"actual_total_tokens": 1000, "reserved_tokens": 1000, "items": []},
            created_at=now,
        )
    )
    await db_session.commit()

    async with await auth_client_factory(owner) as client:
        sum_resp = await client.get("/usage/summary?days=14")
        assert sum_resp.status_code == 200
        summary = sum_resp.json()

        assert summary["token_balance"] == 18000
        assert summary["reserved_tokens"] == 25000
        assert summary["total_spent"] == 7000
        assert summary["total_granted"] == 50000
        assert (
            summary["token_balance"]
            + summary["reserved_tokens"]
            + summary["total_spent"]
            == summary["total_granted"]
        )
        assert len(summary["daily_usage"]) == 14
        assert summary["daily_usage"][-1]["tokens_used"] == 7000

        by_action = {row["action"]: row["tokens_used"] for row in summary["by_action"]}
        assert by_action == {
            "full_gen": 4000,
            "section_regen": 0,
            "webhook_sync": 3000,
        }

        by_project = {row["project_name"]: row for row in summary["by_project"]}
        assert "Secret Project" not in by_project
        assert by_project["Atlas API"]["is_deleted"] is False
        assert by_project["Atlas API"]["tokens_used"] == 4000
        assert by_project["Legacy CLI"]["is_deleted"] is True
        assert by_project["Legacy CLI"]["tokens_used"] == 3000

        rec_ids = {r["id"] for r in summary["recommendations"]}
        assert "low_balance_full_gen" in rec_ids
        assert "high_webhook_share" in rec_ids
        assert "heavy_single_item" in rec_ids

        # Activity hides internal *_hold and 0-token failed refunds
        act_resp = await client.get("/usage/activity")
        assert act_resp.status_code == 200
        act = act_resp.json()
        assert act["total"] == 2
        assert act["has_more"] is False
        assert {item["project_name"] for item in act["items"]} == {"Atlas API", "Legacy CLI"}

        full_gen_item = next(i for i in act["items"] if i["action"] == "full_gen")
        assert full_gen_item["tokens_used"] == 4000
        assert any(
            sub["label"] == "API Reference"
            and sub["tokens"] == 2400
            and "backend/app/main.py" in sub["files"]
            for sub in full_gen_item["items"]
        )

        # Filtering by action & project works
        filtered = await client.get(f"/usage/activity?action=webhook_sync")
        assert filtered.status_code == 200
        assert filtered.json()["total"] == 1
        assert filtered.json()["items"][0]["project_name"] == "Legacy CLI"

        by_proj_filter = await client.get(f"/usage/activity?project_id={project.id}")
        assert by_proj_filter.status_code == 200
        assert by_proj_filter.json()["total"] == 1
        assert by_proj_filter.json()["items"][0]["project_name"] == "Atlas API"


async def test_usage_summary_zero_spend_onboarding_recommendation(
    auth_client_factory,
    make_user,
):
    fresh = await make_user("fresh-usage@test.chronodoc.local", "Fresh User", token_balance=50000)

    async with await auth_client_factory(fresh) as client:
        resp = await client.get("/usage/summary")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total_spent"] == 0
        assert data["reserved_tokens"] == 0
        assert any(r["id"] == "zero_spend_onboarding" for r in data["recommendations"])
