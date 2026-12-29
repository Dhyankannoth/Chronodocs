import { IDS, expect, setupMockApi, test } from "./mockApi";

test.use({ viewport: { width: 390, height: 844 } });

async function expectNoHorizontalOverflow(page: import("@playwright/test").Page) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Expected scrollWidth (${metrics.scrollWidth}) <= innerWidth + 1 (${metrics.innerWidth + 1})`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

test.describe("Mobile responsive layout (390x844)", () => {
  test("keeps side navbar permanently visible as a 56px sticky icon rail and renders Docs, Updates, Jobs, and Settings without horizontal overflow", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1, role: "owner" });

    // Projects dashboard with permanent GlobalShell icon rail
    await page.goto("/projects");
    await expect(
      page.getByRole("heading", { name: "Projects", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Open navigation" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Close navigation" })).toHaveCount(0);
    const globalSidebarMetrics = await page.getByLabel("Workspace sidebar").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { width: Math.round(r.width), position: cs.position };
    });
    expect(globalSidebarMetrics.position).toBe("sticky");
    expect(globalSidebarMetrics.width).toBeGreaterThanOrEqual(48);
    expect(globalSidebarMetrics.width).toBeLessThanOrEqual(64);
    await expectNoHorizontalOverflow(page);

    // Docs workspace with permanent ProjectShell icon rail
    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await expect(
      page.getByRole("heading", { name: "API Reference", level: 1 }),
    ).toBeVisible();
    const projectSidebarMetrics = await page.getByLabel("Project sidebar").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { width: Math.round(r.width), position: cs.position };
    });
    expect(projectSidebarMetrics.position).toBe("sticky");
    expect(projectSidebarMetrics.width).toBeGreaterThanOrEqual(48);
    expect(projectSidebarMetrics.width).toBeLessThanOrEqual(64);
    await expectNoHorizontalOverflow(page);

    // Open & close mobile document list drawer
    await page.getByRole("button", { name: "Open documents list" }).click();
    await expect(
      page.getByRole("button", { name: "Close document list" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close document list" }).click();

    // Navigate directly via the permanent non-collapsible ProjectShell side navbar
    await page.getByRole("link", { name: /Pending updates/i }).click();
    await expect(
      page.getByRole("heading", { name: "Pending updates" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Navigate to Jobs via permanent side navbar
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Jobs" })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Navigate to Settings via permanent side navbar
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Project settings" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
