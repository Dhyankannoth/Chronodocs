# Frontend Workspace

The frontend (`frontend/`) is a minimal React 19 + Vite + TypeScript + Tailwind CSS v4 app covering every currently implemented backend route. I skipped heavy WYSIWYG editors and UI component frameworks in favor of semantic HTML, plain `<textarea>` Markdown editing with live sanitized preview, flat neutral stone/zinc surfaces, one teal accent (`#0f766e`), and `lucide-react` icons.

## Stack & patterns

- **Contract-first types:** FastAPI's OpenAPI 3.1 schema is exported to `frontend/openapi.json` and compiled into `frontend/src/api/schema.d.ts` via `openapi-typescript` (`npm run generate:api`). All API functions in `src/api/client.ts` send `credentials: "include"` and throw `ApiError` (which parses both plain string `detail` errors and structured `409` `{message, current_version, current_content}` conflict objects).
- **Server state:** TanStack Query with centralized keys in `src/api/queryKeys.ts`. Mutations invalidate related caches cleanly (for example, approving a pending update invalidates `pendingUpdatesAll`, `document`, and `documents`; starting or finishing a generation job invalidates `jobs`, `documents`, `me`, and `usageAll`).
- **Role gating as UX, not security:** Helpers in `src/lib/rbac.ts` (`canEdit`, `canAdminProject`, `canLeaveProject`) hide write controls for viewers while backend dependencies enforce the real `403`/`404` checks (`N.F.R.4`).
- **Layout shell (`framed-sheet`):** Tinted `stone-100` L-frame (240px sidebar + 48px top bar) framing an inset white workspace card with 1px `stone-200` borders. Collapses into slide-over drawers on mobile (`390px`) with zero horizontal overflow.
- **Typography:** `Plus Jakarta Sans` (400, 500, 600) for UI prose, `IBM Plex Mono` restricted to commit SHAs, slugs, URLs, file paths, diffs, and code blocks, and `tabular-nums` for balances, versions, scores, and counts.

## Route map

| Route | Component | Purpose |
| --- | --- | --- |
| `/login` | `LoginPage` | GitHub & Google OAuth sign-in |
| `/settings` | `AccountSettingsPage` | Profile, balance, explicit provider linking, `?linked=` notice, sign out |
| `/projects` | `ProjectsPage` | Active project list (`X / 2`), New project modal, GitHub link/inspect onboarding |
| `/usage` | `UsageDashboardPage` | Token budget bar, breakdown & daily chart, expandable per-file receipts, recommendations |
| `/projects/:projectId/docs` (`/:docId`) | `DocumentsWorkspace` | Doc rail, Markdown importer, sanitized reader, section editor, `409` modal, revision history |
| `/projects/:projectId/updates` | `PendingUpdatesPage` | Status tabs, unified `diffLines` viewer, approve/reject/`409` Force approve |
| `/projects/:projectId/jobs` | `JobsPage` | Full-repo `202` job history and live `1500 ms` progress polling |
| `/projects/:projectId/settings` | `ProjectSettingsPage` | General settings (repo URL lock), collaborators, ownership transfer, webhooks, reindex, delete |

## Verification & CI

- **Unit & integration tests (`npm test`):** Vitest + React Testing Library + MSW v3 across 11 test files (**62 tests**) covering auth, link intents, projects, GitHub onboarding, webhooks, safe Markdown XSS neutralization, document import/`409` recovery/revisions, pending updates diffs/force-approve, job polling, search/reindex, usage dashboard, and Viewer RBAC.
- **End-to-end tests (`npm run test:e2e`):** Playwright in headless Chromium against a stateful hermetic mock API (`frontend/e2e/mockApi.ts`) matching `openapi.json`, across 6 spec files (**21 tests**) with automatic `pageerror` failure guards, live XSS verification (`window.__xss === undefined`), and `390×844` mobile layout checks.
- **CI (`.github/workflows/ci.yml`):** `frontend-ci` runs `npm ci`, `npm run build` (`tsc -b && vite build`), `npm test`, `npx playwright install --with-deps chromium`, and `npm run test:e2e`.
