import { describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Outlet, Route, Routes } from "react-router-dom";
import { API_URL } from "../../../api/client";
import { queryKeys } from "../../../api/queryKeys";
import type { ProjectOut } from "../../../api/types";
import {
  TEST_DOC_ID,
  TEST_PENDING_UPDATE,
  TEST_PROJECT,
  TEST_PROJECT_ID,
  TEST_SECTION_ID,
  TEST_UPDATE_ID,
  TEST_USER,
} from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import { PendingUpdatesPage } from "../index";

function renderUpdatesPage(project: ProjectOut = TEST_PROJECT) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/projects/:projectId"
        element={<Outlet context={{ project }} />}
      >
        <Route path="updates" element={<PendingUpdatesPage />} />
        <Route
          path="docs/:docId"
          element={<div data-testid="doc-page">Doc page</div>}
        />
      </Route>
    </Routes>,
    { initialEntries: [`/projects/${project.id}/updates`] },
  );
}

describe("PendingUpdatesPage", () => {
  it("renders unified diff with added and removed lines, metadata, and section link", async () => {
    renderUpdatesPage();

    const headingLink = await screen.findByRole("link", {
      name: /Authentication/i,
    });
    expect(headingLink).toHaveAttribute(
      "href",
      `/projects/${TEST_PROJECT_ID}/docs/${TEST_DOC_ID}#section-${TEST_SECTION_ID}`,
    );

    expect(screen.getByText("f1e2d3c")).toBeInTheDocument();
    expect(screen.getByText("Auto-synced")).toBeInTheDocument();

    const diff = screen.getByLabelText("Proposed changes");
    expect(within(diff).getByText("+1")).toBeInTheDocument();
    expect(within(diff).getByText("-1")).toBeInTheDocument();

    const removed = diff.querySelector('[data-diff-type="removed"]');
    const added = diff.querySelector('[data-diff-type="added"]');
    expect(removed).toHaveTextContent("-Removed: Tokens expire after 24 hours.");
    expect(added).toHaveTextContent(
      "+Added: Tokens expire after 12 hours and support refresh rotation.",
    );
  });

  it("switches status filter tabs and queries backend with status param", async () => {
    const requestedStatuses: (string | null)[] = [];
    server.use(
      http.get(`${API_URL}/projects/:projectId/pending-updates`, ({ request }) => {
        const status = new URL(request.url).searchParams.get("status");
        requestedStatuses.push(status);
        if (status === "approved") {
          return HttpResponse.json([
            {
              ...TEST_PENDING_UPDATE,
              id: "approved-1",
              section_heading: "Approved section",
              status: "approved",
              reviewed_at: "2026-12-25T05:00:00Z",
            },
          ]);
        }
        if (status === null) {
          return HttpResponse.json([TEST_PENDING_UPDATE]);
        }
        if (status === "pending") {
          return HttpResponse.json([TEST_PENDING_UPDATE]);
        }
        return HttpResponse.json([]);
      }),
    );

    const user = userEvent.setup();
    renderUpdatesPage();

    await screen.findByText("Authentication");
    expect(requestedStatuses).toContain("pending");

    await user.click(screen.getByRole("tab", { name: "Approved" }));
    expect(await screen.findByText("Approved section")).toBeInTheDocument();
    expect(requestedStatuses).toContain("approved");

    await user.click(screen.getByRole("tab", { name: "Rejected" }));
    expect(await screen.findByText("No rejected updates")).toBeInTheDocument();
    expect(requestedStatuses).toContain("rejected");

    await user.click(screen.getByRole("tab", { name: "All" }));
    expect(await screen.findByText("Authentication")).toBeInTheDocument();
    expect(requestedStatuses).toContain(null);
  });

  it("shows amber warning badge when base_version differs from current_version", async () => {
    server.use(
      http.get(`${API_URL}/projects/:projectId/pending-updates`, () =>
        HttpResponse.json([
          {
            ...TEST_PENDING_UPDATE,
            base_version: 1,
            current_version: 3,
          },
        ]),
      ),
    );

    renderUpdatesPage();

    expect(await screen.findByText("Base v1 vs current v3")).toBeInTheDocument();
  });

  it("approves a pending update and invalidates update and document queries", async () => {
    let approveUrl = "";
    server.use(
      http.post(
        `${API_URL}/projects/:projectId/pending-updates/:updateId/approve`,
        ({ request }) => {
          approveUrl = request.url;
          return HttpResponse.json({
            ...TEST_PENDING_UPDATE,
            status: "approved",
            reviewed_by: TEST_USER.id,
            reviewed_at: "2026-12-25T05:00:00Z",
          });
        },
      ),
    );

    const user = userEvent.setup();
    const { queryClient } = renderUpdatesPage();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    await screen.findByText("Authentication");
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(
      await screen.findByText(/Approved update for "Authentication"/i),
    ).toBeInTheDocument();
    expect(approveUrl).toContain(`/pending-updates/${TEST_UPDATE_ID}/approve`);
    expect(approveUrl).not.toContain("force=true");

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.pendingUpdatesAll(TEST_PROJECT_ID),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.document(TEST_PROJECT_ID, TEST_DOC_ID),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.documents(TEST_PROJECT_ID),
    });
  });

  it("rejects a pending update", async () => {
    let rejectCalled = false;
    server.use(
      http.post(
        `${API_URL}/projects/:projectId/pending-updates/:updateId/reject`,
        () => {
          rejectCalled = true;
          return HttpResponse.json({
            ...TEST_PENDING_UPDATE,
            status: "rejected",
            reviewed_by: TEST_USER.id,
            reviewed_at: "2026-12-25T05:00:00Z",
          });
        },
      ),
    );

    const user = userEvent.setup();
    renderUpdatesPage();

    await screen.findByText("Authentication");
    await user.click(screen.getByRole("button", { name: "Reject" }));

    expect(
      await screen.findByText(/Rejected update for "Authentication"/i),
    ).toBeInTheDocument();
    expect(rejectCalled).toBe(true);
  });

  it("handles 409 version conflict and supports force approve with ?force=true", async () => {
    const calls: string[] = [];
    server.use(
      http.post(
        `${API_URL}/projects/:projectId/pending-updates/:updateId/approve`,
        ({ request }) => {
          calls.push(request.url);
          const force = new URL(request.url).searchParams.get("force");
          if (force !== "true") {
            return HttpResponse.json(
              {
                detail: {
                  message: "Section was edited since this update was generated.",
                  current_version: 4,
                  current_content: "Updated manually on v4.",
                },
              },
              { status: 409 },
            );
          }
          return HttpResponse.json({
            ...TEST_PENDING_UPDATE,
            status: "approved",
            reviewed_by: TEST_USER.id,
            reviewed_at: "2026-12-25T05:00:00Z",
          });
        },
      ),
    );

    const user = userEvent.setup();
    renderUpdatesPage();

    await screen.findByText("Authentication");
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(
      await screen.findByText("Version conflict detected"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Section was edited since this update was generated."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Current section content (v4)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Updated manually on v4.")).toBeInTheDocument();

    // Card stays visible with Force approve button
    expect(screen.getByText("Authentication")).toBeInTheDocument();
    const forceBtn = screen.getByRole("button", { name: "Force approve" });
    await user.click(forceBtn);

    await waitFor(() => {
      expect(
        screen.getByText(/Force-approved update for "Authentication"/i),
      ).toBeInTheDocument();
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toContain("force=true");
    expect(calls[1]).toContain("force=true");
  });

  it("hides Approve, Reject, and Force approve buttons for Viewer role", async () => {
    renderUpdatesPage({ ...TEST_PROJECT, role: "viewer" });

    await screen.findByText("Authentication");
    expect(screen.getByLabelText("Proposed changes")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reject" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Force approve" }),
    ).not.toBeInTheDocument();
  });
});
