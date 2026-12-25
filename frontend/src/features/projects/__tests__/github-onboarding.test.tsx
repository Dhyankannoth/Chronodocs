import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet, Route, Routes } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { API_URL } from "../../../api/client";
import type { ProjectOut } from "../../../api/types";
import {
  TEST_DOC_LIST_ITEM,
  TEST_PROJECT,
  TEST_PROJECT_ID,
  TEST_USER,
} from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import {
  PENDING_GITHUB_INTENT_KEY,
  savePendingGitHubIntent,
} from "../../auth";
import { ProjectSettingsPage, ProjectsPage } from "../index";

function ProjectOutletStub({ project }: { project: ProjectOut }) {
  return <Outlet context={{ project }} />;
}

describe("GitHub Link, Repo Inspection, and Auto-Generate/Import Onboarding", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it("prompts unlinked Google user to link GitHub when submitting a GitHub URL", async () => {
    server.use(
      http.get(`${API_URL}/auth/me`, () =>
        HttpResponse.json({
          ...TEST_USER,
          linked_providers: ["google"],
        }),
      ),
    );

    renderWithProviders(<ProjectsPage />, {
      initialEntries: ["/projects"],
      routePath: "/projects",
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /new project/i }));

    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/project name/i), "Atlas Docs");
    await user.type(
      within(dialog).getByLabelText(/github repository url/i),
      "https://github.com/maya/atlas-docs",
    );
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));

    const linkDialog = await screen.findByRole("dialog", {
      name: /link your github account/i,
    });
    expect(
      within(linkDialog).getByText("https://github.com/maya/atlas-docs"),
    ).toBeInTheDocument();
    expect(
      within(linkDialog).getByRole("button", {
        name: /link github and continue/i,
      }),
    ).toBeInTheDocument();
  });

  it("auto-resumes after ?linked=github, creates project, and auto-generates when repo has no docs", async () => {
    let generateCalled = false;
    server.use(
      http.get(`${API_URL}/auth/me`, () =>
        HttpResponse.json({
          ...TEST_USER,
          linked_providers: ["google", "github"],
        }),
      ),
      http.post(`${API_URL}/projects/inspect-repo`, () =>
        HttpResponse.json({
          repo_url: "https://github.com/maya/code-only",
          default_branch: "main",
          commit_sha: "abc123def456",
          has_existing_docs: false,
          doc_files: [],
          total_doc_files: 0,
        }),
      ),
      http.post(`${API_URL}/projects`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            ...TEST_PROJECT,
            id: "auto-proj-1",
            name: String(body.name),
            github_repo_url: String(body.github_repo_url),
            default_branch: String(body.default_branch),
            collaborator_count: 1,
          },
          { status: 201 },
        );
      }),
      http.post(`${API_URL}/projects/auto-proj-1/generate`, () => {
        generateCalled = true;
        return HttpResponse.json(
          { job_id: "job-1", status: "queued", reserved_tokens: 4000 },
          { status: 202 },
        );
      }),
    );

    savePendingGitHubIntent({
      kind: "create_with_repo",
      userId: TEST_USER.id,
      createdAt: Date.now(),
      name: "Code Only",
      github_repo_url: "https://github.com/maya/code-only",
      default_branch: "main",
    });

    const originalLocation = window.location.search;
    window.history.replaceState({}, "", "/projects?linked=github");

    try {
      renderWithProviders(
        <Routes>
          <Route path="/projects" element={<ProjectsPage />} />
          <Route
            path="/projects/:projectId/jobs"
            element={<div>Jobs page destination</div>}
          />
        </Routes>,
        { initialEntries: ["/projects?linked=github"] },
      );

      expect(await screen.findByText("Jobs page destination")).toBeInTheDocument();
      expect(generateCalled).toBe(true);
      expect(window.sessionStorage.getItem(PENDING_GITHUB_INTENT_KEY)).toBeNull();
    } finally {
      window.history.replaceState({}, "", `/${originalLocation}`);
    }
  });

  it("shows detected docs with auto-ticked generate checkbox and imports existing docs when unchecked", async () => {
    let importCalled = false;
    let generateCalled = false;

    server.use(
      http.post(`${API_URL}/projects/inspect-repo`, () =>
        HttpResponse.json({
          repo_url: "https://github.com/maya/documented-app",
          default_branch: "main",
          commit_sha: "abc123def456",
          has_existing_docs: true,
          doc_files: [
            { path: "README.md", size: 2048 },
            { path: "docs/api.md", size: 4096 },
          ],
          total_doc_files: 2,
        }),
      ),
      http.post(`${API_URL}/projects`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            ...TEST_PROJECT,
            id: "doc-proj-1",
            name: String(body.name),
            github_repo_url: String(body.github_repo_url),
            default_branch: String(body.default_branch),
            collaborator_count: 1,
          },
          { status: 201 },
        );
      }),
      http.post(`${API_URL}/projects/doc-proj-1/documents/import-from-github`, () => {
        importCalled = true;
        return HttpResponse.json([], { status: 201 });
      }),
      http.post(`${API_URL}/projects/doc-proj-1/generate`, () => {
        generateCalled = true;
        return HttpResponse.json(
          { job_id: "job-2", status: "queued", reserved_tokens: 4000 },
          { status: 202 },
        );
      }),
    );

    renderWithProviders(
      <Routes>
        <Route path="/projects" element={<ProjectsPage />} />
        <Route
          path="/projects/:projectId/docs"
          element={<div>Docs import destination</div>}
        />
        <Route
          path="/projects/:projectId/jobs"
          element={<div>Jobs destination</div>}
        />
      </Routes>,
      { initialEntries: ["/projects"] },
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /new project/i }));
    await user.type(screen.getByLabelText(/project name/i), "Documented App");
    await user.type(
      screen.getByLabelText(/github repository url/i),
      "https://github.com/maya/documented-app",
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));

    expect(
      await screen.findByRole("heading", { name: /existing documentation found/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("README.md")).toBeInTheDocument();
    expect(screen.getByText("docs/api.md")).toBeInTheDocument();

    const checkbox = screen.getByRole("checkbox", {
      name: /generate documentation with ai/i,
    });
    expect(checkbox).toBeChecked();

    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();
    await user.click(
      screen.getByRole("button", { name: /create and import repo docs/i }),
    );

    expect(await screen.findByText("Docs import destination")).toBeInTheDocument();
    expect(importCalled).toBe(true);
    expect(generateCalled).toBe(false);
  });

  it("shows partial-failure recovery banner when project creation succeeds but generate returns 402", async () => {
    server.use(
      http.post(`${API_URL}/projects`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            ...TEST_PROJECT,
            id: "partial-proj-1",
            name: String(body.name),
            github_repo_url: String(body.github_repo_url),
            default_branch: "main",
            collaborator_count: 1,
          },
          { status: 201 },
        );
      }),
      http.post(`${API_URL}/projects/partial-proj-1/generate`, () =>
        HttpResponse.json(
          { detail: "Insufficient token balance: required 25000, available 500" },
          { status: 402 },
        ),
      ),
    );

    renderWithProviders(<ProjectsPage />, {
      initialEntries: ["/projects"],
      routePath: "/projects",
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /new project/i }));
    await user.type(screen.getByLabelText(/project name/i), "Low Balance");
    await user.type(
      screen.getByLabelText(/github repository url/i),
      "https://github.com/maya/low-balance",
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));

    expect(
      await screen.findByText(/was created, but documentation setup did not complete/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /retry generation/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /open project/i }),
    ).toBeInTheDocument();
  });

  it("locks GitHub repository URL field in ProjectSettingsPage when documents exist", async () => {
    vi.restoreAllMocks();
    server.use(
      http.get(`${API_URL}/projects/:projectId/documents`, () =>
        HttpResponse.json([TEST_DOC_LIST_ITEM]),
      ),
    );

    renderWithProviders(
      <Routes>
        <Route element={<ProjectOutletStub project={TEST_PROJECT} />}>
          <Route
            path="/projects/:projectId/settings"
            element={<ProjectSettingsPage />}
          />
        </Route>
      </Routes>,
      { initialEntries: [`/projects/${TEST_PROJECT_ID}/settings`] },
    );

    const repoInput = await screen.findByLabelText(/github repository url/i);
    await waitFor(() => {
      expect(repoInput).toBeDisabled();
    });
    expect(
      screen.getByText(/cannot be attached or changed once documents exist/i),
    ).toBeInTheDocument();
  });
});
