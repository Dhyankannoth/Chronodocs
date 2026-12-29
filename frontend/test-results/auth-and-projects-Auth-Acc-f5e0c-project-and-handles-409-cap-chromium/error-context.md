# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: auth-and-projects.spec.ts >> Auth, Account Settings, Projects, and Webhooks >> displays project quota, creates a project, and handles 409 cap
- Location: e2e\auth-and-projects.spec.ts:53:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('link', { name: 'Atlas API' })
Expected: visible
Error: strict mode violation: getByRole('link', { name: 'Atlas API' }) resolved to 2 elements:
    1) <a data-discover="true" href="/projects/22222222-2222-2222-2222-222222222222/docs" class="truncate text-[15px] leading-tight font-medium tracking-[-0.015em] text-ink-display transition-colors duration-[140ms] hover:text-ink-link focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2">Atlas API</a> aka getByRole('link', { name: 'Atlas API', exact: true })
    2) <a data-discover="true" aria-label="Settings for Atlas API" href="/projects/22222222-2222-2222-2222-222222222222/settings" class="inline-flex h-7 w-7 items-center justify-center rounded-ui-sm text-ink-muted transition-colors duration-[140ms] hover:bg-white/[0.08] hover:text-ink-display focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan">…</a> aka getByRole('link', { name: 'Settings for Atlas API' })

Call log:
  - Expect "toBeVisible" getByRole('link', { name: 'Atlas API' }) with timeout 5000ms
  - waiting for getByRole('link', { name: 'Atlas API' })

```

# Page snapshot

```yaml
- generic [ref=e3]:
  - complementary "Workspace sidebar" [ref=e4]:
    - link "Chronodoc" [ref=e6] [cursor=pointer]:
      - /url: /
    - navigation "Primary" [ref=e12]:
      - paragraph [ref=e13]: Workspace
      - link "Projects" [ref=e14] [cursor=pointer]:
        - /url: ""
      - link "Usage" [ref=e18] [cursor=pointer]:
        - /url: /usage
      - link "Account" [ref=e22] [cursor=pointer]:
        - /url: /settings
    - button "Sign out" [ref=e28] [cursor=pointer]
  - generic [ref=e33]:
    - banner [ref=e34]:
      - generic [ref=e35]:
        - link "12,450 tokens" [ref=e36] [cursor=pointer]:
          - /url: /usage
          - generic [ref=e42]: 12,450
          - generic [ref=e43]: tokens
        - link "Account settings" [ref=e44] [cursor=pointer]:
          - /url: /settings
          - generic [ref=e45]: ML
          - generic [ref=e46]: Maya Lin
    - main [ref=e47]:
      - generic [ref=e49]:
        - generic [ref=e50]:
          - generic [ref=e51]:
            - heading "Projects" [level=1] [ref=e52]
            - generic [ref=e53]: 1 / 2 active projects
          - button "New project" [ref=e59] [cursor=pointer]
        - generic [ref=e63]:
          - article [ref=e64]:
            - generic [ref=e65]:
              - generic [ref=e66]:
                - link "Atlas API" [ref=e69] [cursor=pointer]:
                  - /url: /projects/22222222-2222-2222-2222-222222222222/docs
                - generic [ref=e70]: owner
              - link "maya/atlas-api" [ref=e72] [cursor=pointer]:
                - /url: https://github.com/maya/atlas-api
              - generic [ref=e79]:
                - generic [ref=e80]: main
                - generic "a1b2c3d4e5f6789012345678901234567890abcd" [ref=e86]: a1b2c3d
            - generic [ref=e90]:
              - generic [ref=e91]:
                - generic [ref=e92]: 1 doc
                - link "1 pending" [ref=e93] [cursor=pointer]:
                  - /url: /projects/22222222-2222-2222-2222-222222222222/updates
              - generic [ref=e94]:
                - link "Settings for Atlas API" [ref=e95] [cursor=pointer]:
                  - /url: /projects/22222222-2222-2222-2222-222222222222/settings
                - link "Open" [ref=e99] [cursor=pointer]:
                  - /url: /projects/22222222-2222-2222-2222-222222222222/docs
          - button "Add project Slot 02 available" [ref=e103] [cursor=pointer]:
            - generic [ref=e106]: Add project
            - generic [ref=e107]: Slot 02 available
```

# Test source

```ts
  1   | import { API_ORIGIN, IDS, expect, setupMockApi, test } from "./mockApi";
  2   | 
  3   | test.describe("Auth, Account Settings, Projects, and Webhooks", () => {
  4   |   test("redirects unauthenticated visitors to /login with OAuth links", async ({
  5   |     page,
  6   |   }) => {
  7   |     await setupMockApi(page, { authed: false });
  8   | 
  9   |     await page.goto("/projects");
  10  |     await expect(page).toHaveURL(/\/login$/);
  11  |     await expect(
  12  |       page.getByRole("heading", { name: "Sign in to Chronodoc" }),
  13  |     ).toBeVisible();
  14  | 
  15  |     const githubLink = page.getByRole("link", {
  16  |       name: "Continue with GitHub",
  17  |     });
  18  |     const googleLink = page.getByRole("link", {
  19  |       name: "Continue with Google",
  20  |     });
  21  |     await expect(githubLink).toHaveAttribute(
  22  |       "href",
  23  |       `${API_ORIGIN}/auth/github/login`,
  24  |     );
  25  |     await expect(googleLink).toHaveAttribute(
  26  |       "href",
  27  |       `${API_ORIGIN}/auth/google/login`,
  28  |     );
  29  |   });
  30  | 
  31  |   test("shows linked provider notice on /settings?linked=github and cleans URL", async ({
  32  |     page,
  33  |   }) => {
  34  |     await setupMockApi(page, { linkedProviders: ["github"] });
  35  | 
  36  |     await page.goto("/settings?linked=github");
  37  |     await expect(
  38  |       page.getByText("GitHub account linked successfully."),
  39  |     ).toBeVisible();
  40  | 
  41  |     await expect
  42  |       .poll(() => new URL(page.url()).search)
  43  |       .toBe("");
  44  |     await expect(page).toHaveURL(/\/settings$/);
  45  | 
  46  |     const linkGoogle = page.getByRole("link", { name: "Link Google" });
  47  |     await expect(linkGoogle).toHaveAttribute(
  48  |       "href",
  49  |       `${API_ORIGIN}/auth/google/link`,
  50  |     );
  51  |   });
  52  | 
  53  |   test("displays project quota, creates a project, and handles 409 cap", async ({
  54  |     page,
  55  |   }) => {
  56  |     const mock = await setupMockApi(page, { projectCount: 1 });
  57  | 
  58  |     await page.goto("/projects");
  59  |     await expect(page.getByText("1 / 2 active projects")).toBeVisible();
> 60  |     await expect(page.getByRole("link", { name: "Atlas API" })).toBeVisible();
      |                                                                 ^ Error: expect(locator).toBeVisible() failed
  61  | 
  62  |     // Simulate server-side 409 cap race inside Create project modal
  63  |     mock.forceCreateProjectCap(
  64  |       "You have reached the limit of 2 active projects.",
  65  |     );
  66  |     await page.getByRole("button", { name: "New project" }).click();
  67  |     await page.getByLabel("Project name").fill("Overflow Project");
  68  |     await page.getByRole("button", { name: "Create project" }).click();
  69  |     await expect(
  70  |       page.getByRole("alert").getByText("You have reached the limit of 2 active projects."),
  71  |     ).toBeVisible();
  72  | 
  73  |     // Retry create with GitHub repo URL inspects repo (no docs) and auto-starts generation -> /jobs
  74  |     await page.getByLabel("Project name").fill("Nova Service");
  75  |     await page
  76  |       .getByLabel(/GitHub repository URL/i)
  77  |       .fill("https://github.com/maya/nova-service");
  78  |     await page.getByRole("button", { name: "Continue" }).click();
  79  |     await expect(page).toHaveURL(/\/projects\/proj-\d+\/jobs$/);
  80  | 
  81  |     // Return to /projects and verify 2 / 2 cap UI disables creation
  82  |     await page.goto("/projects");
  83  |     await expect(page.getByText("2 / 2 active projects")).toBeVisible();
  84  |     await expect(
  85  |       page.getByText("Project limit reached. Delete a project to create another."),
  86  |     ).toBeVisible();
  87  |     await expect(page.getByRole("button", { name: "New project" })).toBeDisabled();
  88  |   });
  89  | 
  90  |   test("edits project settings, updates collaborator role, handles 429 delete limit, and transfers ownership", async ({
  91  |     page,
  92  |   }) => {
  93  |     const mock = await setupMockApi(page, { projectCount: 1, role: "owner" });
  94  | 
  95  |     await page.goto(`/projects/${IDS.project1}/settings`);
  96  |     await expect(
  97  |       page.getByRole("heading", { name: "Project settings" }),
  98  |     ).toBeVisible();
  99  | 
  100 |     // Edit general settings
  101 |     await page.getByLabel("Project name").fill("Atlas Platform");
  102 |     await page.getByLabel("Default branch").fill("release");
  103 |     await page.getByRole("button", { name: "Save changes" }).click();
  104 |     await expect(page.getByText("Project settings saved.")).toBeVisible();
  105 |     await expect(page.getByLabel("Project name")).toHaveValue("Atlas Platform");
  106 |     await expect(page.getByLabel("Default branch")).toHaveValue("release");
  107 | 
  108 |     // Change collaborator role
  109 |     const roleSelect = page.getByLabel("Role for Devon Patel");
  110 |     await expect(roleSelect).toHaveValue("editor");
  111 |     await roleSelect.selectOption("viewer");
  112 |     await expect(page.getByText("Updated Devon Patel to viewer.")).toBeVisible();
  113 |     await expect(roleSelect).toHaveValue("viewer");
  114 | 
  115 |     // Delete project hits 429 monthly deletion limit
  116 |     mock.forceDeleteLimit(
  117 |       "Monthly deletion limit reached (maximum 2 project deletions per month).",
  118 |     );
  119 |     await page.getByRole("button", { name: "Delete project" }).click();
  120 |     await page.getByRole("button", { name: "Confirm delete" }).click();
  121 |     await expect(
  122 |       page
  123 |         .getByRole("dialog")
  124 |         .getByRole("alert")
  125 |         .getByText(/Monthly deletion limit reached/i),
  126 |     ).toBeVisible();
  127 |     await page.getByRole("button", { name: "Cancel" }).click();
  128 | 
  129 |     // Ownership transfer demotes current user to editor and hides owner-only danger zone
  130 |     await page
  131 |       .getByRole("button", { name: "Transfer ownership to Devon Patel" })
  132 |       .click();
  133 |     await page.getByRole("button", { name: "Confirm transfer" }).click();
  134 |     await expect(
  135 |       page.getByText("Ownership transferred to Devon Patel."),
  136 |     ).toBeVisible();
  137 |     await expect(
  138 |       page.getByRole("button", { name: "Delete project" }),
  139 |     ).toHaveCount(0);
  140 |     await expect(
  141 |       page.getByRole("button", { name: "Leave project" }),
  142 |     ).toBeVisible();
  143 |   });
  144 | 
  145 |   test("shows webhook URL, reveals one-time secret, dismisses it, and never persists to Web Storage", async ({
  146 |     page,
  147 |   }) => {
  148 |     await setupMockApi(page, { projectCount: 1, role: "owner" });
  149 | 
  150 |     await page.goto(`/projects/${IDS.project1}/settings`);
  151 | 
  152 |     const payloadUrlInput = page.getByLabel("Payload URL");
  153 |     await expect(payloadUrlInput).toHaveValue(
  154 |       `${API_ORIGIN}/webhooks/github/${IDS.project1}`,
  155 |     );
  156 | 
  157 |     await page
  158 |       .getByRole("button", { name: "Generate webhook secret" })
  159 |       .click();
  160 | 
```