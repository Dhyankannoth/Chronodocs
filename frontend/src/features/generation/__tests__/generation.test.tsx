import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Outlet, Route, Routes } from "react-router-dom";
import { API_URL } from "../../../api/client";
import { queryKeys } from "../../../api/queryKeys";
import type { ProjectOut } from "../../../api/types";
import {
  TEST_JOB,
  TEST_PENDING_UPDATE,
  TEST_PROJECT,
  TEST_PROJECT_ID,
  TEST_SECTION_1,
} from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import {
  GenerateDocsButton,
  JobsPage,
  RegenerateSectionButton,
} from "../index";

function renderJobsPage(project: ProjectOut = TEST_PROJECT) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/projects/:projectId"
        element={<Outlet context={{ project }} />}
      >
        <Route path="jobs" element={<JobsPage />} />
        <Route path="updates" element={<div data-testid="updates-page" />} />
      </Route>
    </Routes>,
    { initialEntries: [`/projects/${project.id}/jobs`] },
  );
}

describe("Generation features", () => {
  it("triggers generation (202) and navigates to /jobs", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <Routes>
        <Route
          path="/projects/:projectId/docs"
          element={<GenerateDocsButton project={TEST_PROJECT} />}
        />
        <Route
          path="/projects/:projectId/jobs"
          element={<div data-testid="jobs-route">Jobs route</div>}
        />
      </Routes>,
      { initialEntries: [`/projects/${TEST_PROJECT_ID}/docs`] },
    );

    await user.click(screen.getByRole("button", { name: "Generate docs" }));
    expect(await screen.findByTestId("jobs-route")).toBeInTheDocument();
  });

  it("shows insufficient tokens error on 402 from triggerGeneration", async () => {
    server.use(
      http.post(`${API_URL}/projects/:projectId/generate`, () =>
        HttpResponse.json(
          { detail: "At least 4000 tokens are required." },
          { status: 402 },
        ),
      ),
    );

    const user = userEvent.setup();
    renderWithProviders(<GenerateDocsButton project={TEST_PROJECT} />);

    await user.click(screen.getByRole("button", { name: "Generate docs" }));
    expect(await screen.findByText("Insufficient tokens")).toBeInTheDocument();
    expect(
      screen.getByText("At least 4000 tokens are required."),
    ).toBeInTheDocument();
  });

  it("hides GenerateDocsButton and RegenerateSectionButton for Viewer or no repo", () => {
    renderWithProviders(
      <>
        <GenerateDocsButton project={{ ...TEST_PROJECT, role: "viewer" }} />
        <GenerateDocsButton
          project={{ ...TEST_PROJECT, github_repo_url: null }}
        />
        <RegenerateSectionButton
          project={{ ...TEST_PROJECT, role: "viewer" }}
          section={TEST_SECTION_1}
        />
        <RegenerateSectionButton
          project={{ ...TEST_PROJECT, github_repo_url: null }}
          section={TEST_SECTION_1}
        />
      </>,
    );
    expect(
      screen.queryByRole("button", { name: "Generate docs" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Regenerate" }),
    ).not.toBeInTheDocument();
  });

  it("polls active jobs until completed and invalidates documents and me", async () => {
    let calls = 0;
    server.use(
      http.get(`${API_URL}/projects/:projectId/jobs`, () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json([
            {
              ...TEST_JOB,
              status: "running",
              progress_pct: 45,
              finished_at: null,
              settled_at: null,
            },
          ]);
        }
        return HttpResponse.json([
          {
            ...TEST_JOB,
            status: "completed",
            progress_pct: 100,
          },
        ]);
      }),
    );

    const { queryClient } = renderJobsPage();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    expect(await screen.findByText("Running")).toBeInTheDocument();
    expect(screen.getByText("45%")).toBeInTheDocument();
    expect(screen.getByText("4,000 tokens reserved")).toBeInTheDocument();

    await waitFor(
      () => {
        expect(screen.getByText("Completed")).toBeInTheDocument();
      },
      { timeout: 3500 },
    );

    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.documents(TEST_PROJECT_ID),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.me,
    });
  });

  it("displays error_message for failed jobs", async () => {
    server.use(
      http.get(`${API_URL}/projects/:projectId/jobs`, () =>
        HttpResponse.json([
          {
            ...TEST_JOB,
            status: "failed",
            progress_pct: 60,
            error_message: "GitHub clone timed out.",
          },
        ]),
      ),
    );

    renderJobsPage();

    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("GitHub clone timed out.")).toBeInTheDocument();
  });

  it("regenerates a section and shows link to pending updates", async () => {
    server.use(
      http.post(
        `${API_URL}/projects/:projectId/sections/:sectionId/regenerate`,
        () => HttpResponse.json(TEST_PENDING_UPDATE, { status: 201 }),
      ),
    );

    const user = userEvent.setup();
    renderWithProviders(
      <RegenerateSectionButton
        project={TEST_PROJECT}
        section={TEST_SECTION_1}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Regenerate" }));

    expect(
      await screen.findByText("Pending update created."),
    ).toBeInTheDocument();
    const reviewLink = screen.getByRole("link", { name: "Review update" });
    expect(reviewLink).toHaveAttribute(
      "href",
      `/projects/${TEST_PROJECT_ID}/updates`,
    );
  });

  it("handles 402 error when regenerating a section", async () => {
    server.use(
      http.post(
        `${API_URL}/projects/:projectId/sections/:sectionId/regenerate`,
        () =>
          HttpResponse.json(
            { detail: "Not enough tokens left." },
            { status: 402 },
          ),
      ),
    );

    const user = userEvent.setup();
    renderWithProviders(
      <RegenerateSectionButton
        project={TEST_PROJECT}
        section={TEST_SECTION_1}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Regenerate" }));

    expect(
      await screen.findByText(/Insufficient tokens: Not enough tokens left\./i),
    ).toBeInTheDocument();
  });
});
