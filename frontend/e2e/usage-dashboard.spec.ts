import { IDS, expect, setupMockApi, test } from "./mockApi";

test.describe("Token Usage Dashboard (/usage)", () => {
  test("navigates from top-bar token balance pill, expands per-file receipt, filters, and toggles 30d chart", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1, tokenBalance: 44000 });

    await page.goto("/projects");
    await page.getByRole("link", { name: /44,000/i }).click();
    await expect(page).toHaveURL(/\/usage$/);

    await expect(
      page.getByRole("heading", { name: "Usage", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("main").getByText("44,000")).toBeVisible();
    await expect(page.getByText("Where tokens went")).toBeVisible();
    await expect(page.getByText("Usage over time")).toBeVisible();
    await expect(page.getByText("Recommended next steps")).toBeVisible();

    // Expand receipt row to reveal exact file attribution
    const receiptBtn = page.getByRole("button", {
      name: /Generated 2 docs from 3 files/i,
    });
    const receiptRow = receiptBtn.locator("..");
    await receiptBtn.click();
    await expect(
      receiptRow.getByText("backend/app/main.py", { exact: true }),
    ).toBeVisible();
    await expect(receiptRow.getByText(/2,400 tokens/)).toBeVisible();

    // Switch chart window to 30d
    await page.getByRole("button", { name: "30d" }).click();
    await expect(page.getByRole("button", { name: "30d" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Filter activity by section_regen
    await page
      .getByLabel("Filter usage by action")
      .selectOption("section_regen");
    await expect(
      page.getByText(/Refreshed section "Authentication" in API Reference/i),
    ).toBeVisible();
    await expect(
      page.getByText(/Generated 2 docs from 3 files/i),
    ).toHaveCount(0);
  });

  test("renders cleanly at 390x844 mobile viewport with zero horizontal overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupMockApi(page, { projectCount: 1, tokenBalance: 44000 });

    await page.goto("/usage");
    await expect(
      page.getByRole("heading", { name: "Usage", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Generated 2 docs from 3 files/i }),
    ).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    void IDS;
  });
});
