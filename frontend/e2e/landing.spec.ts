import { expect, setupMockApi, test } from "./mockApi";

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

test.describe("Chronodoc landing page (/)", () => {
  test("renders hero on desktop (1440x880) without overflow and navigates to /login", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 880 });
    await setupMockApi(page, { authed: false });

    await page.goto("/");
    await expect(
      page.getByRole("heading", {
        name: "Living Docs Synced to Your Code",
        level: 1,
      }),
    ).toBeVisible();
    await expect(page.locator(".navigation-and-hero-root")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // Search dialog shortcut works
    await page.getByRole("button", { name: "Search (Command+K)" }).click();
    const dialog = page.getByRole("dialog", { name: "Search Chronodoc" });
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder("Search Chronodoc").fill("sync");
    await expect(
      dialog.getByText("Pending updates & unified diff review"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Login & Get Started route cleanly to /login
    await page.getByRole("link", { name: "Login" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("heading", { name: "Sign in to Chronodoc" }),
    ).toBeVisible();

    await page.goto("/");
    await page.getByRole("link", { name: "Get Started" }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("renders cleanly on mobile (390x844) without horizontal overflow", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupMockApi(page, { authed: false });

    await page.goto("/");
    await expect(
      page.getByRole("heading", {
        name: "Living Docs Synced to Your Code",
        level: 1,
      }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.getByRole("button", { name: "Open menu" }).click();
    await expect(page.locator(".mobile-menu")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
