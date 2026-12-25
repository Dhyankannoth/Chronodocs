import { IDS, expect, setupMockApi, test } from "./mockApi";

test.describe("Generation Jobs, Pending Updates, Search, Reindex, and Viewer RBAC", () => {
  test("triggers Generate Docs on empty project, polls queued -> running -> completed, and refreshes balance & docs", async ({
    page,
  }) => {
    await setupMockApi(page, {
      projectCount: 1,
      docs: [],
      jobs: [],
      pendingUpdates: [],
      tokenBalance: 12450,
    });

    await page.goto(`/projects/${IDS.project1}/docs`);
    await expect(
      page.getByRole("heading", { name: "No documents yet" }),
    ).toBeVisible();
    await expect(page.getByText("12,450")).toBeVisible();

    await page.getByRole("button", { name: "Generate docs" }).click();

    await expect(page).toHaveURL(new RegExp(`/projects/${IDS.project1}/jobs$`));
    // Queued -> Running -> Completed transitions via 1.5s polling
    await expect(page.getByText("Queued")).toBeVisible();
    await expect(page.getByText("8,450")).toBeVisible();

    await expect(page.getByText("Running")).toBeVisible({ timeout: 6000 });
    await expect(page.getByText("Completed")).toBeVisible({ timeout: 6000 });
    // Balance refreshed after settlement refund (+1,500 -> 9,950)
    await expect(page.getByText("9,950")).toBeVisible();

    // Navigating to Docs shows the newly generated documentation
    await page.getByRole("link", { name: "Docs", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Architecture Overview", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "System Design" }),
    ).toBeVisible();
  });

  test("shows 402 insufficient tokens error banner when Generate Docs fails", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, {
      projectCount: 1,
      docs: [],
      jobs: [],
      tokenBalance: 250,
    });
    mock.forceLowTokens(
      "Insufficient tokens: 4,000 required, 250 available.",
    );

    await page.goto(`/projects/${IDS.project1}/docs`);
    await page.getByRole("button", { name: "Generate docs" }).click();

    const alert = page.getByRole("alert");
    await expect(alert).toContainText("Insufficient tokens");
    await expect(alert).toContainText("4,000 required, 250 available.");
  });

  test("regenerates a section to create a pending update and reviews approve, reject, and 409 force approve", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, {
      projectCount: 1,
      pendingUpdates: [],
    });

    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    const authArticle = page.locator(`#section-${IDS.section1}`);
    await authArticle.getByRole("button", { name: "Regenerate" }).click();

    await expect(
      authArticle.getByText("Pending update created."),
    ).toBeVisible();
    await authArticle.getByRole("link", { name: "Review update" }).click();

    await expect(page).toHaveURL(
      new RegExp(`/projects/${IDS.project1}/updates$`),
    );

    // Diff viewer renders + / - changes
    await expect(page.locator('[data-diff-type="added"]').first()).toBeVisible();

    // Test 409 conflict -> Force approve (?force=true)
    mock.forceApproveConflict({
      message: "Section was edited since this proposal was generated.",
      current_version: 4,
      current_content: "Manual hotfix applied at v4.",
    });

    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Version conflict detected")).toBeVisible();
    await expect(
      page.getByText("Manual hotfix applied at v4."),
    ).toBeVisible();

    await page.getByRole("button", { name: "Force approve" }).click();
    await expect(
      page.getByText('Force-approved update for "Authentication".'),
    ).toBeVisible();
    expect(mock.state.approveForceCalls).toBe(1);

    // Add two fresh pending updates directly to test standard approve and reject
    mock.state.pendingUpdatesByProject[IDS.project1].push(
      {
        id: "upd-approve-1",
        section_id: IDS.section1,
        document_id: IDS.doc1,
        section_heading: "Authentication",
        base_version: 3,
        current_version: 3,
        current_content: "Old auth line",
        sync_mode: "auto",
        proposed_content: "New auth line",
        commit_sha: "111122223333444455556666777788889999aaaa",
        status: "pending",
        reviewed_by: null,
        reviewed_at: null,
        created_at: "2026-12-24T17:00:00Z",
      },
      {
        id: "upd-reject-1",
        section_id: IDS.section2,
        document_id: IDS.doc1,
        section_heading: "Rate limits",
        base_version: 1,
        current_version: 1,
        current_content: "Old rate limit line",
        sync_mode: "manual",
        proposed_content: "New rate limit line",
        commit_sha: "bbbb22223333444455556666777788889999cccc",
        status: "pending",
        reviewed_by: null,
        reviewed_at: null,
        created_at: "2026-12-24T17:05:00Z",
      },
    );

    // Reload page so React Query fetches the two fresh pending updates
    await page.reload();

    await expect(page.locator('[data-diff-type="added"]').first()).toBeVisible();
    await expect(page.locator('[data-diff-type="removed"]').first()).toBeVisible();

    // Approve first card (Authentication)
    const authCard = page.locator("article", { hasText: "Authentication" });
    await authCard.getByRole("button", { name: "Approve" }).click();
    await expect(
      page.getByText('Approved update for "Authentication".'),
    ).toBeVisible();

    // Reject remaining card (Rate limits)
    const rateCard = page.locator("article", { hasText: "Rate limits" });
    await rateCard.getByRole("button", { name: "Reject" }).click();
    await expect(
      page.getByText('Rejected update for "Rate limits".'),
    ).toBeVisible();

    // Verify rejected tab shows rejected update
    await page.getByRole("tab", { name: "Rejected" }).click();
    await expect(
      page.locator("article", { hasText: "Rate limits" }),
    ).toBeVisible();
  });

  test("opens SearchModal with Ctrl+K, filters by sync_mode, jumps to #section, and triggers Reindex 202", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, { projectCount: 1 });

    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await expect(
      page.getByRole("heading", { name: "API Reference", level: 1 }),
    ).toBeVisible();

    // Open search via Ctrl+K
    await page.keyboard.press("Control+k");
    const searchDialog = page.getByRole("dialog", {
      name: "Search documentation",
    });
    await expect(searchDialog).toBeVisible();

    await searchDialog.getByPlaceholder("Search sections...").fill("requests");
    await searchDialog.getByRole("button", { name: "Manual" }).click();

    await expect(
      searchDialog.getByRole("button", { name: /Rate limits/i }),
    ).toBeVisible();
    expect(mock.state.lastSearchUrl).toContain("sync_mode=manual");

    await searchDialog.getByRole("button", { name: /Rate limits/i }).click();
    await expect(searchDialog).toHaveCount(0);
    await expect(page).toHaveURL(
      new RegExp(`/projects/${IDS.project1}/docs/${IDS.doc1}#section-${IDS.section2}$`),
    );

    // Reindex 202 in Settings
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Reindex search" }).click();
    await expect(
      page.getByText("Search reindex queued. Updated results will appear shortly."),
    ).toBeVisible();
    expect(mock.state.reindexCalls).toBe(1);
  });

  test("enforces Viewer RBAC with zero write buttons across Docs, Updates, Jobs, and Settings", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1, role: "viewer" });

    // 1. Docs
    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await expect(
      page.getByRole("heading", { name: "API Reference", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "New document" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Import Markdown" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Edit/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Delete/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add section" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Regenerate" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Toggle sync mode/i }),
    ).toHaveCount(0);

    // History drawer is read-only for viewers (no Restore button)
    await page
      .getByRole("button", { name: "History for Authentication" })
      .click();
    const drawer = page.getByRole("dialog", {
      name: "Revision history for Authentication",
    });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Restore" })).toHaveCount(0);
    await drawer.getByRole("button", { name: "Close revision history" }).click();

    // 2. Pending Updates
    await page.getByRole("link", { name: /Pending updates/i }).click();
    await expect(
      page.getByRole("heading", { name: "Pending updates" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reject" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Force approve" }),
    ).toHaveCount(0);

    // 3. Jobs
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Jobs" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Generate docs" }),
    ).toHaveCount(0);

    // 4. Settings
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Project settings" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Transfer ownership/i }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Remove/i })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /webhook secret/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Reindex search" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Delete project" }),
    ).toHaveCount(0);
  });
});
