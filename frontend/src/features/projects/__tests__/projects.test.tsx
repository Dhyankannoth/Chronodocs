import { beforeEach, describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet, Route, Routes } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { API_URL } from "../../../api/client";
import type { ProjectListItem, ProjectOut } from "../../../api/types";
import {
  TEST_COLLABORATORS,
  TEST_COLLAB_USER_ID,
  TEST_PROJECT,
  TEST_PROJECT_ID,
  TEST_PROJECT_LIST_ITEM,
  TEST_USER,
} from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import { ProjectSettingsPage, ProjectsPage } from "../index";

function ProjectOutletStub({ project }: { project: ProjectOut }) {
  return <Outlet context={{ project }} />;
}

describe("ProjectsPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("lists projects and displays active project quota", async () => {
    renderWithProviders(<ProjectsPage />, {
      initialEntries: ["/projects"],
      routePath: "/projects",
    });

    expect(await screen.findByText(TEST_PROJECT_LIST_ITEM.name)).toBeInTheDocument();
    expect(screen.getByText("1 / 2 active projects")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: TEST_PROJECT_LIST_ITEM.name }),
    ).toHaveAttribute("href", `/projects/${TEST_PROJECT_LIST_ITEM.id}/docs`);
    expect(
      screen.queryByText(TEST_PROJECT_LIST_ITEM.role),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(TEST_PROJECT_LIST_ITEM.last_synced_commit_sha!.slice(0, 7)),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /new project/i })).toBeEnabled();
    expect(screen.queryByText(/token budget/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/recent runs/i)).not.toBeInTheDocument();
  });

  it("shows both project slot cards when there are no projects", async () => {
    server.use(
      http.get(`${API_URL}/projects`, () => HttpResponse.json([])),
    );

    renderWithProviders(<ProjectsPage />, {
      initialEntries: ["/projects"],
      routePath: "/projects",
    });

    expect(await screen.findByText("Slot 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Slot 2 of 2")).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    expect(screen.getByText("0 / 2 active projects")).toBeInTheDocument();
  });

  it("places a newly created project into the selected slot (Slot 2 of 2)", async () => {
    let projects: ProjectListItem[] = [];
    server.use(
      http.get(`${API_URL}/projects`, () => HttpResponse.json(projects)),
      http.post(`${API_URL}/projects`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        const created: ProjectOut = {
          ...TEST_PROJECT,
          id: "slot-2-proj",
          name: String(body.name),
          github_repo_url: null,
          default_branch: String(body.default_branch),
          collaborator_count: 1,
        };
        projects = [
          {
            ...TEST_PROJECT_LIST_ITEM,
            id: created.id,
            name: created.name,
            github_repo_url: null,
            default_branch: created.default_branch,
          },
        ];
        return HttpResponse.json(created, { status: 201 });
      }),
    );

    const view = renderWithProviders(
      <Routes>
        <Route path="/projects" element={<ProjectsPage />} />
        <Route
          path="/projects/:projectId/docs"
          element={<div>Docs destination</div>}
        />
      </Routes>,
      { initialEntries: ["/projects"] },
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /slot 2 of 2/i }));

    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/project name/i), "Second Slot API");
    await user.click(within(dialog).getByRole("button", { name: /create project/i }));

    expect(await screen.findByText("Docs destination")).toBeInTheDocument();
    view.unmount();

    renderWithProviders(<ProjectsPage />, {
      initialEntries: ["/projects"],
      routePath: "/projects",
    });

    expect(await screen.findByText("Slot 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Second Slot API")).toBeInTheDocument();
    expect(screen.queryByText("Slot 2 of 2")).not.toBeInTheDocument();
    expect(screen.getByText("1 / 2 active projects")).toBeInTheDocument();
  });

  it("creates a project, trims empty repo URL to null, and navigates to docs", async () => {
    let submittedBody: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API_URL}/projects`, async ({ request }) => {
        submittedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            ...TEST_PROJECT,
            id: "created-proj-1",
            name: String(submittedBody.name),
            github_repo_url: null,
            default_branch: String(submittedBody.default_branch),
            collaborator_count: 1,
          },
          { status: 201 },
        );
      }),
    );

    renderWithProviders(
      <Routes>
        <Route path="/projects" element={<ProjectsPage />} />
        <Route
          path="/projects/:projectId/docs"
          element={<div>Docs destination</div>}
        />
      </Routes>,
      { initialEntries: ["/projects"] },
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /new project/i }));

    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/project name/i), "Docs Only");
    await user.type(within(dialog).getByLabelText(/github repository url/i), "   ");
    await user.click(within(dialog).getByRole("button", { name: /create project/i }));

    expect(await screen.findByText("Docs destination")).toBeInTheDocument();
    expect(submittedBody).toEqual({
      name: "Docs Only",
      github_repo_url: null,
      default_branch: "main",
    });
  });

  it("surfaces 409 project cap error in the modal", async () => {
    server.use(
      http.post(`${API_URL}/projects`, () =>
        HttpResponse.json(
          { detail: "Maximum of 2 active projects reached" },
          { status: 409 },
        ),
      ),
    );

    renderWithProviders(<ProjectsPage />, {
      initialEntries: ["/projects"],
      routePath: "/projects",
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /new project/i }));

    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/project name/i), "Third project");
    await user.click(within(dialog).getByRole("button", { name: /create project/i }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /maximum of 2 active projects/i,
    );
  });

  it("disables New project button when at 2 active projects", async () => {
    const secondProject: ProjectListItem = {
      ...TEST_PROJECT_LIST_ITEM,
      id: "second-project-id",
      name: "Billing Service",
      github_repo_url: null,
    };
    server.use(
      http.get(`${API_URL}/projects`, () =>
        HttpResponse.json([TEST_PROJECT_LIST_ITEM, secondProject]),
      ),
    );

    renderWithProviders(<ProjectsPage />, {
      initialEntries: ["/projects"],
      routePath: "/projects",
    });

    expect(await screen.findByText("2 / 2 active projects")).toBeInTheDocument();
    expect(screen.getByText(/project limit reached/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /new project/i })).toBeDisabled();
  });
});

describe("ProjectSettingsPage", () => {
  it("allows owner to edit general settings and renders webhook and reindex panels", async () => {
    let patchedBody: Record<string, unknown> | null = null;
    server.use(
      http.patch(`${API_URL}/projects/:projectId`, async ({ request }) => {
        patchedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...TEST_PROJECT, ...patchedBody });
      }),
    );

    renderWithProviders(
      <Routes>
        <Route element={<ProjectOutletStub project={TEST_PROJECT} />}>
          <Route
            path="/projects/:projectId/settings"
            element={
              <ProjectSettingsPage
                webhookPanel={() => <div>Webhook panel slot</div>}
                reindexPanel={() => <div>Reindex panel slot</div>}
              />
            }
          />
        </Route>
      </Routes>,
      { initialEntries: [`/projects/${TEST_PROJECT_ID}/settings`] },
    );

    expect(await screen.findByText("Webhook panel slot")).toBeInTheDocument();
    expect(screen.getByText("Reindex panel slot")).toBeInTheDocument();

    const user = userEvent.setup();
    const nameInput = screen.getByLabelText(/project name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Atlas API v2");
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    expect(await screen.findByText(/project settings saved/i)).toBeInTheDocument();
    expect(patchedBody).toEqual({
      name: "Atlas API v2",
      default_branch: TEST_PROJECT.default_branch,
    });
  });

  it("shows read-only settings and hides webhook/reindex/danger zone for viewer", async () => {
    const viewerProject: ProjectOut = { ...TEST_PROJECT, role: "viewer" };
    server.use(
      http.get(`${API_URL}/projects/:projectId/collaborators`, () =>
        HttpResponse.json([
          { ...TEST_COLLABORATORS[0], user_id: "other-owner-id", email: "owner@chronodoc.dev" },
          {
            user_id: TEST_USER.id,
            email: TEST_USER.email,
            name: TEST_USER.name,
            role: "viewer",
            joined_at: "2026-12-05T14:30:00Z",
          },
        ]),
      ),
    );

    renderWithProviders(
      <Routes>
        <Route element={<ProjectOutletStub project={viewerProject} />}>
          <Route
            path="/projects/:projectId/settings"
            element={
              <ProjectSettingsPage
                webhookPanel={() => <div>Webhook panel slot</div>}
                reindexPanel={() => <div>Reindex panel slot</div>}
              />
            }
          />
        </Route>
      </Routes>,
      { initialEntries: [`/projects/${TEST_PROJECT_ID}/settings`] },
    );

    expect(await screen.findByText("viewer", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save changes/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Webhook panel slot")).not.toBeInTheDocument();
    expect(screen.queryByText("Reindex panel slot")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete project/i })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /leave project/i })).toBeInTheDocument();
  });

  it("allows owner to change collaborator role", async () => {
    let updatedRole: string | null = null;
    server.use(
      http.patch(
        `${API_URL}/projects/:projectId/collaborators/:userId`,
        async ({ request }) => {
          const body = (await request.json()) as { role: "editor" | "viewer" };
          updatedRole = body.role;
          return HttpResponse.json({
            ...TEST_COLLABORATORS[1],
            role: body.role,
          });
        },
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

    const roleSelect = await screen.findByLabelText(
      `Role for ${TEST_COLLABORATORS[1].name}`,
    );
    const user = userEvent.setup();
    await user.selectOptions(roleSelect, "viewer");

    await waitFor(() => {
      expect(updatedRole).toBe("viewer");
    });
    expect(
      await screen.findByText(/updated devon patel to viewer/i),
    ).toBeInTheDocument();
  });

  it("allows owner to remove a collaborator via confirm modal", async () => {
    let removedUserId: string | null = null;
    server.use(
      http.delete(
        `${API_URL}/projects/:projectId/collaborators/:userId`,
        ({ params }) => {
          removedUserId = String(params.userId);
          return new HttpResponse(null, { status: 204 });
        },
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

    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: `Remove ${TEST_COLLABORATORS[1].name}`,
      }),
    );

    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /confirm remove/i }));

    await waitFor(() => {
      expect(removedUserId).toBe(TEST_COLLAB_USER_ID);
    });
    expect(await screen.findByText(/collaborator removed/i)).toBeInTheDocument();
  });

  it("allows owner to transfer ownership via confirm modal", async () => {
    let transferredTo: string | null = null;
    server.use(
      http.post(
        `${API_URL}/projects/:projectId/transfer-ownership`,
        async ({ request }) => {
          const body = (await request.json()) as { new_owner_id: string };
          transferredTo = body.new_owner_id;
          return HttpResponse.json({
            ...TEST_COLLABORATORS[1],
            role: "owner",
          });
        },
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

    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: `Transfer ownership to ${TEST_COLLABORATORS[1].name}`,
      }),
    );

    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: /confirm transfer/i }),
    );

    await waitFor(() => {
      expect(transferredTo).toBe(TEST_COLLAB_USER_ID);
    });
    expect(
      await screen.findByText(/ownership transferred to devon patel/i),
    ).toBeInTheDocument();
  });

  it("allows non-owner to leave project and navigates to /projects", async () => {
    const editorProject: ProjectOut = { ...TEST_PROJECT, role: "editor" };
    let deletedUserId: string | null = null;
    server.use(
      http.delete(
        `${API_URL}/projects/:projectId/collaborators/:userId`,
        ({ params }) => {
          deletedUserId = String(params.userId);
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );

    renderWithProviders(
      <Routes>
        <Route element={<ProjectOutletStub project={editorProject} />}>
          <Route
            path="/projects/:projectId/settings"
            element={<ProjectSettingsPage />}
          />
        </Route>
        <Route path="/projects" element={<div>Projects list destination</div>} />
      </Routes>,
      { initialEntries: [`/projects/${TEST_PROJECT_ID}/settings`] },
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /leave project/i }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /confirm leave/i }));

    await waitFor(() => {
      expect(deletedUserId).toBe(TEST_USER.id);
    });
    expect(
      await screen.findByText("Projects list destination"),
    ).toBeInTheDocument();
  });

  it("surfaces 429 monthly deletion cap cleanly in the delete project modal", async () => {
    server.use(
      http.delete(`${API_URL}/projects/:projectId`, () =>
        HttpResponse.json(
          { detail: "Monthly project deletion limit (2/month) reached" },
          { status: 429 },
        ),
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

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /delete project/i }));

    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /confirm delete/i }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /monthly project deletion limit/i,
    );
  });
});
