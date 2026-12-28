import { API_ORIGIN, IDS, expect, setupMockApi, test } from "./mockApi";

test.describe("Link GitHub, Repo Doc Detection, and Auto-Generate/Import", () => {
  test("unlinked Google user is prompted to link GitHub, then auto-creates and generates on return", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, {
      projectCount: 0,
      linkedProviders: ["google"],
      hasExistingRepoDocs: false,
    });

    await page.goto("/projects");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Auto Repo");
    await page
      .getByLabel(/GitHub repository URL/i)
      .fill("https://github.com/maya/auto-repo");
    await page.getByRole("button", { name: "Continue" }).click();

    // Link GitHub modal appears before any project creation
    await expect(
      page.getByRole("dialog", { name: "Link your GitHub account" }),
    ).toBeVisible();
    expect(mock.state.projects).toHaveLength(0);

    // Intercept the OAuth link redirect and simulate GitHub linking completion
    await page.route(`${API_ORIGIN}/auth/github/link**`, async (route) => {
      const reqUrl = new URL(route.request().url());
      expect(reqUrl.searchParams.get("next")).toBe("/projects");
      mock.state.user.linked_providers = ["google", "github"];
      await route.fulfill({
        status: 302,
        headers: {
          Location: "http://127.0.0.1:4173/projects?linked=github",
        },
      });
    });

    await page.getByRole("button", { name: "Link GitHub and continue" }).click();

    // Auto-resumes, inspects repo (no docs), creates project, starts generation, polls to completion
    await expect(page).toHaveURL(/\/projects\/proj-\d+\/jobs$/);
    await expect(
      page.getByRole("heading", { name: "Jobs" }),
    ).toBeVisible();
    await expect(page.getByText(/completed/i)).toBeVisible({ timeout: 10000 });
    expect(mock.state.projects).toHaveLength(1);
    expect(mock.state.projects[0].name).toBe("Auto Repo");
  });

  test("linked user sees existing repo docs with auto-ticked generate box and can import without spending tokens", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, {
      projectCount: 0,
      linkedProviders: ["github"],
      tokenBalance: 12000,
      hasExistingRepoDocs: true,
      repoDocFiles: [
        { path: "README.md", content: "# Hello Repo\n\nExisting overview." },
        { path: "docs/api.md", content: "# API Endpoints\n\nGET /health returns ok." },
      ],
    });

    await page.goto("/projects");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Existing Docs");
    await page
      .getByLabel(/GitHub repository URL/i)
      .fill("https://github.com/maya/existing-docs");
    await page.getByRole("button", { name: "Continue" }).click();

    // Modal shows detected docs with Generate checkbox ticked by default
    await expect(
      page.getByRole("heading", { name: "Existing documentation found" }),
    ).toBeVisible();
    await expect(page.getByText("README.md")).toBeVisible();
    await expect(page.getByText("docs/api.md")).toBeVisible();

    const checkbox = page.getByRole("checkbox", {
      name: /Generate documentation with AI/i,
    });
    await expect(checkbox).toBeChecked();

    await checkbox.uncheck();
    await page
      .getByRole("button", { name: "Create and import repo docs" })
      .click();

    // Redirects straight to Docs GUI with imported Markdown and 0 tokens spent
    await expect(page).toHaveURL(/\/projects\/proj-\d+\/docs/);
    await expect(page.getByText("Existing overview.")).toBeVisible();
    expect(mock.state.user.token_balance).toBe(12000);
  });

  test("locks GitHub repository URL in Project Settings when project already has documents", async ({
    page,
  }) => {
    await setupMockApi(page, {
      projectCount: 1,
      role: "owner",
    });

    await page.goto(`/projects/${IDS.project1}/settings`);
    const repoInput = page.getByLabel("GitHub repository URL");
    await expect(repoInput).toBeDisabled();
    await expect(
      page.getByText(/cannot be attached or changed once documents exist/i),
    ).toBeVisible();
  });
});
