# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: sync-ai-and-search.spec.ts >> Generation Jobs, Pending Updates, Search, Reindex, and Viewer RBAC >> triggers Generate Docs on empty project, polls queued -> running -> completed, and refreshes balance & docs
- Location: e2e\sync-ai-and-search.spec.ts:4:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByText('Queued')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByText('Queued') with timeout 5000ms
  - waiting for getByText('Queued')

```

```yaml
- complementary "Project sidebar":
  - link "Chronodoc":
    - /url: /
  - text: Switch project
  - combobox "Switch project":
    - option "Atlas API" [selected]
    - option "All projects"
  - text: owner main
  - navigation "Project navigation":
    - paragraph: Project
    - link "Docs":
      - /url: /projects/22222222-2222-2222-2222-222222222222/docs
    - link "Pending updates":
      - /url: /projects/22222222-2222-2222-2222-222222222222/updates
    - link "Jobs":
      - /url: /projects/22222222-2222-2222-2222-222222222222/jobs
    - link "Settings":
      - /url: /projects/22222222-2222-2222-2222-222222222222/settings
  - link "All projects":
    - /url: /projects
  - button "Sign out"
- banner:
  - button "Search docs Ctrl K"
  - link "9,950 tokens":
    - /url: /usage
  - link "Account settings":
    - /url: /settings
    - text: ML Maya Lin
- main:
  - paragraph: Background Runs
  - heading "Jobs" [level=1]
  - paragraph: Track background documentation generation and sync runs for this project.
  - button "Generate docs"
  - text: Full generation Completed 4,000 tokens reserved
  - progressbar "Full generation progress"
  - text: "100% Started:"
  - time: Dec 29, 12:38 PM
  - text: "Finished:"
  - time: Dec 29, 12:38 PM
```

# Test source

```ts
  1   | import { IDS, expect, setupMockApi, test } from "./mockApi";
  2   | 
  3   | test.describe("Generation Jobs, Pending Updates, Search, Reindex, and Viewer RBAC", () => {
  4   |   test("triggers Generate Docs on empty project, polls queued -> running -> completed, and refreshes balance & docs", async ({
  5   |     page,
  6   |   }) => {
  7   |     await setupMockApi(page, {
  8   |       projectCount: 1,
  9   |       docs: [],
  10  |       jobs: [],
  11  |       pendingUpdates: [],
  12  |       tokenBalance: 12450,
  13  |     });
  14  | 
  15  |     await page.goto(`/projects/${IDS.project1}/docs`);
  16  |     await expect(
  17  |       page.getByRole("heading", { name: "No documents yet" }),
  18  |     ).toBeVisible();
  19  |     await expect(page.getByText("12,450")).toBeVisible();
  20  | 
  21  |     await page.getByRole("button", { name: "Generate docs" }).click();
  22  | 
  23  |     await expect(page).toHaveURL(new RegExp(`/projects/${IDS.project1}/jobs$`));
  24  |     // Queued -> Running -> Completed transitions via 1.5s polling
> 25  |     await expect(page.getByText("Queued")).toBeVisible();
      |                                            ^ Error: expect(locator).toBeVisible() failed
  26  |     await expect(page.getByText("8,450")).toBeVisible();
  27  | 
  28  |     await expect(page.getByText("Running")).toBeVisible({ timeout: 6000 });
  29  |     await expect(page.getByText("Completed")).toBeVisible({ timeout: 6000 });
  30  |     // Balance refreshed after settlement refund (+1,500 -> 9,950)
  31  |     await expect(page.getByText("9,950")).toBeVisible();
  32  | 
  33  |     // Navigating to Docs shows the newly generated documentation
  34  |     await page.getByRole("link", { name: "Docs", exact: true }).click();
  35  |     await expect(
  36  |       page.getByRole("heading", { name: "Architecture Overview", level: 1 }),
  37  |     ).toBeVisible();
  38  |     await expect(
  39  |       page.getByRole("heading", { name: "System Design" }),
  40  |     ).toBeVisible();
  41  |   });
  42  | 
  43  |   test("shows 402 insufficient tokens error banner when Generate Docs fails", async ({
  44  |     page,
  45  |   }) => {
  46  |     const mock = await setupMockApi(page, {
  47  |       projectCount: 1,
  48  |       docs: [],
  49  |       jobs: [],
  50  |       tokenBalance: 250,
  51  |     });
  52  |     mock.forceLowTokens(
  53  |       "Insufficient tokens: 4,000 required, 250 available.",
  54  |     );
  55  | 
  56  |     await page.goto(`/projects/${IDS.project1}/docs`);
  57  |     await page.getByRole("button", { name: "Generate docs" }).click();
  58  | 
  59  |     const alert = page.getByRole("alert");
  60  |     await expect(alert).toContainText("Insufficient tokens");
  61  |     await expect(alert).toContainText("4,000 required, 250 available.");
  62  |   });
  63  | 
  64  |   test("regenerates a section to create a pending update and reviews approve, reject, and 409 force approve", async ({
  65  |     page,
  66  |   }) => {
  67  |     const mock = await setupMockApi(page, {
  68  |       projectCount: 1,
  69  |       pendingUpdates: [],
  70  |     });
  71  | 
  72  |     await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
  73  |     const authArticle = page.locator(`#section-${IDS.section1}`);
  74  |     await authArticle.getByRole("button", { name: "Regenerate" }).click();
  75  | 
  76  |     await expect(
  77  |       authArticle.getByText("Pending update created."),
  78  |     ).toBeVisible();
  79  |     await authArticle.getByRole("link", { name: "Review update" }).click();
  80  | 
  81  |     await expect(page).toHaveURL(
  82  |       new RegExp(`/projects/${IDS.project1}/updates$`),
  83  |     );
  84  | 
  85  |     // Diff viewer renders + / - changes
  86  |     await expect(page.locator('[data-diff-type="added"]').first()).toBeVisible();
  87  | 
  88  |     // Test 409 conflict -> Force approve (?force=true)
  89  |     mock.forceApproveConflict({
  90  |       message: "Section was edited since this proposal was generated.",
  91  |       current_version: 4,
  92  |       current_content: "Manual hotfix applied at v4.",
  93  |     });
  94  | 
  95  |     await page.getByRole("button", { name: "Approve" }).click();
  96  |     await expect(page.getByText("Version conflict detected")).toBeVisible();
  97  |     await expect(
  98  |       page.getByText("Manual hotfix applied at v4."),
  99  |     ).toBeVisible();
  100 | 
  101 |     await page.getByRole("button", { name: "Force approve" }).click();
  102 |     await expect(
  103 |       page.getByText('Force-approved update for "Authentication".'),
  104 |     ).toBeVisible();
  105 |     expect(mock.state.approveForceCalls).toBe(1);
  106 | 
  107 |     // Add two fresh pending updates directly to test standard approve and reject
  108 |     mock.state.pendingUpdatesByProject[IDS.project1].push(
  109 |       {
  110 |         id: "upd-approve-1",
  111 |         section_id: IDS.section1,
  112 |         document_id: IDS.doc1,
  113 |         section_heading: "Authentication",
  114 |         base_version: 3,
  115 |         current_version: 3,
  116 |         current_content: "Old auth line",
  117 |         sync_mode: "auto",
  118 |         proposed_content: "New auth line",
  119 |         commit_sha: "111122223333444455556666777788889999aaaa",
  120 |         status: "pending",
  121 |         reviewed_by: null,
  122 |         reviewed_at: null,
  123 |         created_at: "2026-12-24T17:00:00Z",
  124 |       },
  125 |       {
```