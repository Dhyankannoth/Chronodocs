# Projects and Collaborators API Test Results

Date: 2026-12-23
Database: `chronodoc-db` (PostgreSQL 18.7 + `pgvector` 1.0.0 on `127.0.0.1:5433`)
Command: `cd backend && .\.venv\Scripts\pytest.exe -v`
Final result: **53 passed, 0 failed, 0 warnings** (35 new project/collaborator tests + 18 existing auth tests)

## 1. What failed during TDD (before passing)

### A. Expected RED runs (test written before code)
- `tests/test_projects_service.py` failed on import (`ModuleNotFoundError: No module named 'app.projects'`) before writing `schemas.py` and `service.py`.
- `tests/test_project_roles.py` failed on import (`ModuleNotFoundError: No module named 'app.projects.dependencies'`) before writing `dependencies.py`.
- `tests/test_projects_routes.py` and `tests/test_collaborators_routes.py` failed (`11 failed`, returning `404 Not Found` on `/projects` and `/projects/{id}/...`) before writing `router.py` and wiring it into `app/main.py`.

### B. Real test-fixture issues caught and fixed on the first route + concurrency run
On the very first run of the route and concurrency suites (`8 passed, 7 failed`):
1. **Shared session rollback in route tests (4 failures):** `auth_client_factory` originally handed the test's own `db_session` into FastAPI's `get_db`. Whenever a route returned `400`, `409`, or `429` and called `await db.rollback()`, SQLAlchemy rolled back uncommitted setup rows and expired ORM objects on the test session (causing a `401` on the next request and `MissingGreenlet` when reading `project.id`).
   - **Fix:** Updated `tests/conftest.py` so setup helpers commit to their savepoint and each HTTP request gets its own `AsyncSession(bind=db_conn, join_transaction_mode="create_savepoint")`, matching production (one session per request) while still rolling back the outer connection at the end of every test.
2. **Flush order in concurrency test setup (3 failures):** `setup_db.add_all([user, p1])` flushed `INSERT INTO projects` before `INSERT INTO users`, tripping `fk_projects_created_by_users`.
   - **Fix:** Flushed `user` before inserting `p1` in `test_projects_concurrency.py`.

### C. Proving the `FOR UPDATE` row lock actually stops races
To make sure the concurrency tests weren't passing by luck, I synchronized workers with `asyncio.Barrier` on pre-opened connections and temporarily turned `lock_user_for_quota()` into a no-op (`return` without `SELECT ... FOR UPDATE`):

| Test | Desired outcome | Actual outcome WITHOUT `FOR UPDATE` | Actual outcome WITH `FOR UPDATE` |
| --- | --- | --- | --- |
| `test_concurrent_create_with_one_existing_allows_only_one_more` | 1 succeeds, 1 fails, user ends at 2 projects | **FAILED:** both succeeded (`assert 2 == 1`), user ended with 3 active projects | **PASSED:** 1 succeeded, 1 raised `ProjectLimitReachedError`, user ended at 2 |
| `test_concurrent_five_creates_from_zero_allows_only_two` | 2 succeed, 3 fail, user ends at 2 projects | **FAILED:** all 5 succeeded (`assert 5 == 2`), user ended with 5 active projects | **PASSED:** 2 succeeded, 3 raised `ProjectLimitReachedError`, user ended at 2 |
| `test_concurrent_deletes_at_one_used_allows_only_one_more` | 1 succeeds, 1 fails, monthly deletions stay at 2 | **FAILED:** both succeeded (`assert 2 == 1`), user hit 3 deletions in the same month | **PASSED:** 1 succeeded, 1 raised `DeletionLimitReachedError`, deletions stayed at 2 |
| `test_double_click_delete_on_same_project_returns_one_204_and_one_404` | One `204` and one `404`, 1 deletion row logged | **PASSED:** `[204, 404]` (protected by project row lock + re-check) | **PASSED:** `[204, 404]`, 1 deletion row logged |

---

## 2. Service unit tests (`tests/test_projects_service.py`)

| Test | Desired outcome | Actual outcome | Status |
| --- | --- | --- | --- |
| `test_create_project_adds_owner_and_returns_project` | Creates project row and adds creator as `owner` in `project_collaborators` | Project created with `created_by == alice.id` and `role == "owner"` | PASS |
| `test_create_project_allows_second_project` | User can own 2 active projects | Both projects created with distinct UUIDs | PASS |
| `test_create_project_blocks_third_project` | 3rd active project raises `ProjectLimitReachedError` (`F.R.8`) | Raised `ProjectLimitReachedError` | PASS |
| `test_joined_projects_count_toward_two_project_limit` | Owning 1 + joining 1 as `editor` blocks creating a 3rd | Raised `ProjectLimitReachedError` | PASS |
| `test_list_user_projects_returns_only_member_projects_with_roles` | Lists owned and joined projects with caller's role, hides strangers' projects | Returned `{owned: "owner", joined: "viewer"}` only | PASS |
| `test_get_project_for_user_returns_none_for_non_member` | Non-member gets `None`; member gets project, role, and member count | Non-member got `None`; owner got `role="owner"`, `collaborator_count=1` | PASS |
| `test_update_project_changes_requested_fields_only` | Partial update changes `name` and `default_branch` without clearing `github_repo_url` | Only `name` and `default_branch` changed | PASS |
| `test_delete_project_removes_project_and_logs_deletion` | Hard-deletes project, cascades collaborators, inserts `project_deletions` row (`N.F.R.12`) | Project and collaborators gone; `project_deletions` row saved with project name | PASS |
| `test_delete_project_enforces_two_per_month_cap` | 3rd deletion in the same UTC month raises `DeletionLimitReachedError` (`F.R.9`) | First 2 succeeded; 3rd raised `DeletionLimitReachedError` | PASS |
| `test_deletions_from_previous_month_do_not_count_and_boundary_holds` | Blocked at `2026-11-30 23:59:59 UTC` after 2 Nov deletes; allowed again at `2026-12-01 00:00:00 UTC` | Blocked in Nov, allowed 2 in Dec, blocked on 3rd in Dec | PASS |
| `test_delete_project_preserves_and_backfills_token_usage_logs_and_cascades_children` | Cascades `documents` and `invite_codes`, sets `token_usage_logs.project_id = NULL`, and backfills missing `project_name_snapshot` (`F.R.4`) | Doc and invite deleted; token log kept with `project_id=None` and `project_name_snapshot="Snapshot Repo"` | PASS |
| `test_update_collaborator_role_switches_editor_viewer_and_protects_owner` | Switches `editor` <-> `viewer`; blocks changing `owner` row or setting `'owner'` | Role toggled cleanly; raised `OwnerRoleProtectedError` and `InvalidRoleChangeError` | PASS |
| `test_remove_collaborator_rules_and_owner_cannot_leave` | Blocks editor kicking viewer; allows self-leave and owner kick; blocks owner leaving with prompt to delete or transfer ownership | All 4 cases matched, owner error text prompts delete or transfer ownership | PASS |
| `test_transfer_ownership_promotes_member_and_lets_former_owner_leave` | Rejects stranger/self; promotes member to `owner`, demotes old owner to `editor`, and lets former owner leave | Ownership transferred without unique-index error; former owner left cleanly | PASS |

---

## 3. Role guard tests (`tests/test_project_roles.py`)

| Test | Desired outcome | Actual outcome | Status |
| --- | --- | --- | --- |
| `test_unauthenticated_request_gets_401_before_project_lookup` | Missing session cookie returns `401` | Returned `401` | PASS |
| `test_malformed_project_uuid_returns_422` | Non-UUID `project_id` returns `422` | Returned `422` | PASS |
| `test_non_member_and_missing_project_both_get_404` | Non-member gets `404` so project existence isn't leaked (`N.F.R.4`) | Both returned `404` | PASS |
| `test_viewer_passes_viewer_and_fails_editor_and_owner_with_403` | Viewer gets `200` on viewer route, `403` on editor and owner routes | Returned `200`, `403`, `403` | PASS |
| `test_editor_passes_viewer_and_editor_and_fails_owner_with_403` | Editor gets `200` on viewer and editor routes, `403` on owner route | Returned `200`, `200`, `403` | PASS |
| `test_owner_passes_all_three_role_levels` | Owner gets `200` on all three | Returned `200`, `200`, `200` | PASS |

---

## 4. HTTP route tests (`tests/test_projects_routes.py` & `tests/test_collaborators_routes.py`)

| Test | Desired outcome | Actual outcome | Status |
| --- | --- | --- | --- |
| `test_list_projects_requires_auth_and_starts_empty` | `GET /projects` returns `401` when logged out, `200 []` for new user | Matched (`401`, `200 []`) | PASS |
| `test_create_project_returns_201_with_owner_role_and_no_secret` | `POST /projects` strips `.git`, returns `201` with `role="owner"`, hides `encrypted_webhook_secret` | Matched (`201`, normalized URL, no secret field) | PASS |
| `test_create_project_rejects_bad_repo_urls_and_invalid_names` | Non-HTTPS/non-GitHub/`javascript:` URLs and blank/>120-char names return `422` | All 7 invalid inputs returned `422` | PASS |
| `test_create_project_returns_409_on_third_active_project` | 3rd `POST /projects` returns `409 Conflict` | Returned `201`, `201`, `409` | PASS |
| `test_get_project_visibility_and_no_secret_exposed` | Owner/editor/viewer get `200` without webhook secret; stranger gets `404` | Matched across all 4 users | PASS |
| `test_patch_project_owner_200_editor_403_stranger_404` | `PATCH /projects/{id}` allows owner (`200`), blocks editor (`403`), hides from stranger (`404`) | Returned `403`, `404`, `200` | PASS |
| `test_delete_project_permissions_monthly_429_and_frees_active_slot` | Editor gets `403`; owner deletes free active slot (`201` on next create), 3rd delete in month returns `429` | Returned `403`, `204`, `201`, `204`, `429` | PASS |
| `test_list_collaborators_viewer_allowed_stranger_404` | Viewer lists members + roles (`200`); stranger gets `404` | Returned `200` and `404` | PASS |
| `test_patch_collaborator_role_permissions_and_validation` | Editor gets `403`; owner switches role (`200`); `role="owner"` is `422`; targeting owner is `400`; missing user is `404` | All 5 status codes matched | PASS |
| `test_remove_collaborator_leave_kick_and_slot_freed` | Editor kicking viewer is `403`; editor leaving frees their 2-project slot; owner kicking viewer is `204` | All steps passed | PASS |
| `test_owner_leaving_prompts_delete_or_transfer_and_transfer_endpoint_works` | Owner leaving returns `400` prompting delete or ownership transfer; `POST .../transfer-ownership` rejects non-owner (`403`), stranger (`404`), self (`400`), promotes member (`200`), and lets former owner leave (`204`) | All 6 assertions passed | PASS |

---

## 5. Post-suite Postgres invariant checks

Ran directly against `chronodoc-db` after the 53-test run finished (including the committed concurrency tests and their `finally` cleanup):

| SQL invariant checked | Desired | Actual |
| --- | --- | --- |
| Users with `> 2` rows in `project_collaborators` | `0` | `0` |
| Projects with `> 1` `owner` in `project_collaborators` | `0` | `0` |
| `token_usage_logs` rows with non-null `project_id` pointing to a missing project | `0` | `0` |
| Leftover `@example.com` or `@test.chronodoc.local` test users in `users` | `0` | `0` |
