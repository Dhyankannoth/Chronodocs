# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: documents-and-editor.spec.ts >> Documents, Markdown Import, XSS Safety, OCC Conflicts, and Revisions >> renders Mermaid diagrams, toggles source view, and handles invalid syntax safely
- Location: e2e\documents-and-editor.spec.ts:249:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: locator('[data-mermaid-diagram=\'true\']').first().locator('.mermaid-diagram svg')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('[data-mermaid-diagram=\'true\']').first().locator('.mermaid-diagram svg') with timeout 5000ms
  - waiting for locator('[data-mermaid-diagram=\'true\']').first().locator('.mermaid-diagram svg')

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
    - link "Pending updates 1 pending updates":
      - /url: /projects/22222222-2222-2222-2222-222222222222/updates
      - text: Pending updates 1
    - link "Jobs":
      - /url: /projects/22222222-2222-2222-2222-222222222222/jobs
    - link "Settings":
      - /url: /projects/22222222-2222-2222-2222-222222222222/settings
  - link "All projects":
    - /url: /projects
  - button "Sign out"
- banner:
  - button "Search docs Ctrl K"
  - link "12,450 tokens":
    - /url: /usage
  - link "Account settings":
    - /url: /settings
    - text: ML Maya Lin
- main:
  - complementary:
    - text: Documents
    - button "New document"
    - button "Import Markdown"
    - navigation "Documents list":
      - link "API Reference api-reference":
        - /url: /projects/22222222-2222-2222-2222-222222222222/docs/33333333-3333-3333-3333-333333333333
  - paragraph: Documentation
  - heading "API Reference" [level=1]
  - paragraph: api-reference
  - button "Edit"
  - button "Delete"
  - article:
    - heading "System Flow" [level=2]
    - text: v1
    - button "Toggle sync mode for System Flow": Auto-synced
    - button "History for System Flow": History
    - button "Edit System Flow": Edit
    - button "Move System Flow up" [disabled]
    - button "Move System Flow down" [disabled]
    - button "Regenerate"
    - button "Delete System Flow"
    - paragraph: "Architecture overview:"
    - figure:
      - text: Mermaid diagram
      - status: Rendering diagram…
    - paragraph: "Broken example:"
    - figure:
      - text: Mermaid diagram
      - status: Rendering diagram…
  - button "Add section"
```

# Test source

```ts
  197 |     await conflictDialog
  198 |       .getByRole("button", { name: "Overwrite with my draft" })
  199 |       .click();
  200 | 
  201 |     await expect(conflictDialog).toHaveCount(0);
  202 |     await expect(page.getByText(userDraft)).toBeVisible();
  203 |     await expect(
  204 |       page.locator(`#section-${IDS.section1}`).getByText("v6"),
  205 |     ).toBeVisible();
  206 |   });
  207 | 
  208 |   test("opens revision history drawer, toggles diff, and restores an older revision", async ({
  209 |     page,
  210 |   }) => {
  211 |     await setupMockApi(page, { projectCount: 1 });
  212 | 
  213 |     await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
  214 |     await page
  215 |       .getByRole("button", { name: "History for Authentication" })
  216 |       .click();
  217 | 
  218 |     const drawer = page.getByRole("dialog", {
  219 |       name: "Revision history for Authentication",
  220 |     });
  221 |     await expect(drawer).toBeVisible();
  222 |     await expect(
  223 |       drawer.getByText("Use an API key header on every request."),
  224 |     ).toBeVisible();
  225 | 
  226 |     // Toggle diff on the older imported revision (second card, sorted newest first)
  227 |     const diffButtons = drawer.getByRole("button", { name: "Diff" });
  228 |     await diffButtons.last().click();
  229 |     await expect(drawer.getByRole("button", { name: "Hide diff" })).toBeVisible();
  230 | 
  231 |     // Restore the older imported revision
  232 |     const restoreButtons = drawer.getByRole("button", { name: "Restore" });
  233 |     await restoreButtons.last().click();
  234 | 
  235 |     await expect(
  236 |       drawer.getByText("Restored section to version v3."),
  237 |     ).toBeVisible();
  238 | 
  239 |     await drawer
  240 |       .getByRole("button", { name: "Close revision history" })
  241 |       .click();
  242 |     await expect(
  243 |       page.locator(`#section-${IDS.section1}`).getByText(
  244 |         "Use an API key header on every request.",
  245 |       ),
  246 |     ).toBeVisible();
  247 |   });
  248 | 
  249 |   test("renders Mermaid diagrams, toggles source view, and handles invalid syntax safely", async ({
  250 |     page,
  251 |   }) => {
  252 |     const markdownWithMermaid = [
  253 |       "Architecture overview:",
  254 |       "",
  255 |       "```mermaid",
  256 |       "flowchart LR",
  257 |       "  A[Push] --> B[Webhook]",
  258 |       '  click A "javascript:alert(1)"',
  259 |       "```",
  260 |       "",
  261 |       "Broken example:",
  262 |       "",
  263 |       "```mermaid",
  264 |       "flowchart LR",
  265 |       "  A --> ??? [broken",
  266 |       "```",
  267 |     ].join("\n");
  268 | 
  269 |     const mock = await setupMockApi(page, {
  270 |       projectCount: 1,
  271 |       sections: [
  272 |         {
  273 |           id: IDS.section1,
  274 |           document_id: IDS.doc1,
  275 |           project_id: IDS.project1,
  276 |           heading: "System Flow",
  277 |           heading_level: 2,
  278 |           position: 0,
  279 |           content: markdownWithMermaid,
  280 |           sync_mode: "auto",
  281 |           version: 1,
  282 |           updated_at: "2026-12-20T09:15:00Z",
  283 |         },
  284 |       ],
  285 |     });
  286 | 
  287 |     await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
  288 |     await expect(
  289 |       page.getByRole("heading", { name: "System Flow" }),
  290 |     ).toBeVisible();
  291 | 
  292 |     const figures = page.locator("[data-mermaid-diagram='true']");
  293 |     await expect(figures).toHaveCount(2);
  294 | 
  295 |     const validFigure = figures.nth(0);
  296 |     const validSvg = validFigure.locator(".mermaid-diagram svg");
> 297 |     await expect(validSvg).toBeVisible();
      |                            ^ Error: expect(locator).toBeVisible() failed
  298 |     const box = await validSvg.boundingBox();
  299 |     expect(box).not.toBeNull();
  300 |     expect(box!.width).toBeGreaterThan(0);
  301 |     expect(box!.height).toBeGreaterThan(0);
  302 | 
  303 |     // Toggle Source -> Diagram
  304 |     await validFigure.getByRole("button", { name: "Source" }).click();
  305 |     await expect(validFigure.locator("pre.mermaid-source")).toContainText(
  306 |       "flowchart LR",
  307 |     );
  308 |     await validFigure.getByRole("button", { name: "Diagram" }).click();
  309 |     await expect(validSvg).toBeVisible();
  310 | 
  311 |     // Invalid diagram fallback
  312 |     const invalidFigure = figures.nth(1);
  313 |     await expect(invalidFigure.getByText("Diagram syntax error")).toBeVisible();
  314 |     await expect(invalidFigure.locator("pre.mermaid-source")).toContainText(
  315 |       "A --> ??? [broken",
  316 |     );
  317 | 
  318 |     const audit = await page.evaluate(() => {
  319 |       const proseNodes = Array.from(document.querySelectorAll(".md-prose"));
  320 |       let scriptCount = 0;
  321 |       let jsHrefCount = 0;
  322 | 
  323 |       for (const root of proseNodes) {
  324 |         scriptCount += root.querySelectorAll("script").length;
  325 |         for (const link of Array.from(root.querySelectorAll("a"))) {
  326 |           const href = (link.getAttribute("href") ?? "").trim().toLowerCase();
  327 |           if (href.startsWith("javascript:")) {
  328 |             jsHrefCount += 1;
  329 |           }
  330 |         }
  331 |       }
  332 | 
  333 |       return {
  334 |         xssGlobal: (window as unknown as { __xss?: unknown }).__xss,
  335 |         scriptCount,
  336 |         jsHrefCount,
  337 |       };
  338 |     });
  339 | 
  340 |     expect(audit.xssGlobal).toBeUndefined();
  341 |     expect(audit.scriptCount).toBe(0);
  342 |     expect(audit.jsHrefCount).toBe(0);
  343 |     mock.assertNoPageErrors();
  344 |   });
  345 | });
  346 | 
```