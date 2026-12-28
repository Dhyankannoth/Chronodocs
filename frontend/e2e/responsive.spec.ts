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
  test("opens/closes navigation drawer and renders Docs, Updates, Jobs, and Settings without horizontal overflow", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1, role: "owner" });

    // Projects dashboard
    await page.goto("/projects");
    await expect(
      page.getByRole("heading", { name: "Projects", level: 1 }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Open & close GlobalShell navigation drawer
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(
      page.getByRole("button", { name: "Close navigation" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close navigation" }).click();
    await expect(
      page.getByRole("button", { name: "Close navigation" }),
    ).toHaveCount(0);

    // Docs workspace
    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await expect(
      page.getByRole("heading", { name: "API Reference", level: 1 }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Open & close mobile document list drawer
    await page.getByRole("button", { name: "Open documents list" }).click();
    await expect(
      page.getByRole("button", { name: "Close document list" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close document list" }).click();

    // Open ProjectShell nav drawer and navigate to Pending Updates
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("link", { name: /Pending updates/i }).click();
    await expect(
      page.getByRole("heading", { name: "Pending updates" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Navigate to Jobs via mobile drawer
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("link", { name: "Jobs", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Jobs" })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Navigate to Settings via mobile drawer
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Project settings" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
