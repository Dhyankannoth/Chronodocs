import { API_ORIGIN, IDS, expect, setupMockApi, test } from "./mockApi";

test.describe("Auth, Account Settings, Projects, and Webhooks", () => {
  test("redirects unauthenticated visitors to /login with OAuth links", async ({
    page,
  }) => {
    await setupMockApi(page, { authed: false });

    await page.goto("/projects");
    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("heading", { name: "Sign in to Chronodoc" }),
    ).toBeVisible();

    const githubLink = page.getByRole("link", {
      name: "Continue with GitHub",
    });
    const googleLink = page.getByRole("link", {
      name: "Continue with Google",
    });
    await expect(githubLink).toHaveAttribute(
      "href",
      `${API_ORIGIN}/auth/github/login`,
    );
    await expect(googleLink).toHaveAttribute(
      "href",
      `${API_ORIGIN}/auth/google/login`,
    );
  });

  test("shows linked provider notice on /settings?linked=github and cleans URL", async ({
    page,
  }) => {
    await setupMockApi(page, { linkedProviders: ["github"] });

    await page.goto("/settings?linked=github");
    await expect(
      page.getByText("GitHub account linked successfully."),
    ).toBeVisible();

    await expect
      .poll(() => new URL(page.url()).search)
      .toBe("");
    await expect(page).toHaveURL(/\/settings$/);

    const linkGoogle = page.getByRole("link", { name: "Link Google" });
    await expect(linkGoogle).toHaveAttribute(
      "href",
      `${API_ORIGIN}/auth/google/link`,
    );
  });

  test("displays project quota, creates a project, and handles 409 cap", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, { projectCount: 1 });

    await page.goto("/projects");
    await expect(page.getByText("1 / 2 active projects")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Atlas API", exact: true }),
    ).toBeVisible();

    // Simulate server-side 409 cap race inside Create project modal
    mock.forceCreateProjectCap(
      "You have reached the limit of 2 active projects.",
    );
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Overflow Project");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Create project" })
      .click();
    await expect(
      page.getByRole("alert").getByText("You have reached the limit of 2 active projects."),
    ).toBeVisible();

    // Retry create with GitHub repo URL inspects repo (no docs) and auto-starts generation -> /jobs
    await page.getByLabel("Project name").fill("Nova Service");
    await page
      .getByLabel(/GitHub repository URL/i)
      .fill("https://github.com/maya/nova-service");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/projects\/proj-\d+\/jobs$/);

    // Return to /projects and verify 2 / 2 cap UI disables creation
    await page.goto("/projects");
    await expect(page.getByText("2 / 2 active projects")).toBeVisible();
    await expect(
      page.getByText("Project limit reached. Delete a project to create another."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "New project" })).toBeDisabled();
  });

  test("edits project settings, updates collaborator role, handles 429 delete limit, and transfers ownership", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, { projectCount: 1, role: "owner" });

    await page.goto(`/projects/${IDS.project1}/settings`);
    await expect(
      page.getByRole("heading", { name: "Project settings" }),
    ).toBeVisible();

    // Edit general settings
    await page.getByLabel("Project name").fill("Atlas Platform");
    await page.getByLabel("Default branch").fill("release");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Project settings saved.")).toBeVisible();
    await expect(page.getByLabel("Project name")).toHaveValue("Atlas Platform");
    await expect(page.getByLabel("Default branch")).toHaveValue("release");

    // Change collaborator role
    const roleSelect = page.getByLabel("Role for Devon Patel");
    await expect(roleSelect).toHaveValue("editor");
    await roleSelect.selectOption("viewer");
    await expect(page.getByText("Updated Devon Patel to viewer.")).toBeVisible();
    await expect(roleSelect).toHaveValue("viewer");

    // Delete project hits 429 monthly deletion limit
    mock.forceDeleteLimit(
      "Monthly deletion limit reached (maximum 2 project deletions per month).",
    );
    await page.getByRole("button", { name: "Delete project" }).click();
    await page.getByRole("button", { name: "Confirm delete" }).click();
    await expect(
      page
        .getByRole("dialog")
        .getByRole("alert")
        .getByText(/Monthly deletion limit reached/i),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    // Ownership transfer demotes current user to editor and hides owner-only danger zone
    await page
      .getByRole("button", { name: "Transfer ownership to Devon Patel" })
      .click();
    await page.getByRole("button", { name: "Confirm transfer" }).click();
    await expect(
      page.getByText("Ownership transferred to Devon Patel."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Delete project" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Leave project" }),
    ).toBeVisible();
  });

  test("shows webhook URL, reveals one-time secret, dismisses it, and never persists to Web Storage", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1, role: "owner" });

    await page.goto(`/projects/${IDS.project1}/settings`);

    const payloadUrlInput = page.getByLabel("Payload URL");
    await expect(payloadUrlInput).toHaveValue(
      `${API_ORIGIN}/webhooks/github/${IDS.project1}`,
    );

    await page
      .getByRole("button", { name: "Generate webhook secret" })
      .click();

    const secretEl = page.getByTestId("webhook-secret-value");
    await expect(secretEl).toBeVisible();
    const secretText = (await secretEl.textContent())?.trim() ?? "";
    expect(secretText).toMatch(/^whsec_/);

    // Verify secret is never stored in localStorage or sessionStorage
    const storageDump = await page.evaluate(() => ({
      local: Object.entries(window.localStorage),
      session: Object.entries(window.sessionStorage),
    }));
    expect(JSON.stringify(storageDump)).not.toContain(secretText);
    expect(JSON.stringify(storageDump)).not.toContain("whsec_");

    // Dismiss and confirm it disappears and remains absent from storage
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(secretEl).toHaveCount(0);

    const storageAfterDismiss = await page.evaluate(() => ({
      local: Object.entries(window.localStorage),
      session: Object.entries(window.sessionStorage),
    }));
    expect(JSON.stringify(storageAfterDismiss)).not.toContain(secretText);
  });
});
