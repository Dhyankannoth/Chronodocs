import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { API_URL } from "../../../api/client";
import {
  TEST_DOC_ID,
  TEST_PROJECT,
  TEST_PROJECT_ID,
  TEST_SEARCH_HITS,
  TEST_SECTION_ID,
} from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import { ReindexCard, SearchModal } from "../index";

describe("SearchModal", () => {
  it("debounces input and displays ranked search hits", async () => {
    const requestedUrls: string[] = [];
    server.use(
      http.get(`${API_URL}/projects/:projectId/search`, ({ request }) => {
        requestedUrls.push(request.url);
        return HttpResponse.json(TEST_SEARCH_HITS);
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(
      <SearchModal
        projectId={TEST_PROJECT_ID}
        open
        onClose={vi.fn()}
      />,
    );

    const input = screen.getByRole("searchbox", {
      name: "Search documentation",
    });
    await user.type(input, "bearer");

    // Immediately after typing before debounce elapses, search should not yet have fired
    expect(requestedUrls).toHaveLength(0);

    expect(await screen.findByText("Authentication")).toBeInTheDocument();
    expect(screen.getByText("API Reference")).toBeInTheDocument();
    expect(screen.getByText("0.91")).toBeInTheDocument();
    expect(screen.getByText("Auto-synced")).toBeInTheDocument();
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toContain("q=bearer");
    expect(requestedUrls[0]).toContain("limit=10");
  });

  it("filters results by sync_mode toggle", async () => {
    const syncModes: (string | null)[] = [];
    server.use(
      http.get(`${API_URL}/projects/:projectId/search`, ({ request }) => {
        const mode = new URL(request.url).searchParams.get("sync_mode");
        syncModes.push(mode);
        return HttpResponse.json(TEST_SEARCH_HITS);
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(
      <SearchModal
        projectId={TEST_PROJECT_ID}
        open
        onClose={vi.fn()}
      />,
    );

    await user.type(
      screen.getByRole("searchbox", { name: "Search documentation" }),
      "auth",
    );
    await screen.findByText("Authentication");

    await user.click(screen.getByRole("button", { name: "Auto" }));
    await waitFor(() => expect(syncModes).toContain("auto"));

    await user.click(screen.getByRole("button", { name: "Manual" }));
    await waitFor(() => expect(syncModes).toContain("manual"));
  });

  it("renders empty state when search returns no hits", async () => {
    server.use(
      http.get(`${API_URL}/projects/:projectId/search`, () =>
        HttpResponse.json([]),
      ),
    );

    const user = userEvent.setup();
    renderWithProviders(
      <SearchModal
        projectId={TEST_PROJECT_ID}
        open
        onClose={vi.fn()}
      />,
    );

    await user.type(
      screen.getByRole("searchbox", { name: "Search documentation" }),
      "nonexistent",
    );

    expect(
      await screen.findByText("No matching sections"),
    ).toBeInTheDocument();
  });

  it("renders error banner on 502 search failure", async () => {
    server.use(
      http.get(`${API_URL}/projects/:projectId/search`, () =>
        HttpResponse.json(
          { detail: "Embedding service unreachable." },
          { status: 502 },
        ),
      ),
    );

    const user = userEvent.setup();
    renderWithProviders(
      <SearchModal
        projectId={TEST_PROJECT_ID}
        open
        onClose={vi.fn()}
      />,
    );

    await user.type(
      screen.getByRole("searchbox", { name: "Search documentation" }),
      "tokens",
    );

    expect(await screen.findByText("Search unavailable")).toBeInTheDocument();
    expect(
      screen.getByText("Embedding service unreachable."),
    ).toBeInTheDocument();
  });

  it("closes modal and navigates to exact section anchor URL when clicking a hit", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    function LocationSpy() {
      const loc = useLocation();
      return (
        <div data-testid="doc-target">
          {loc.pathname}
          {loc.hash}
        </div>
      );
    }

    renderWithProviders(
      <Routes>
        <Route
          path="/projects/:projectId"
          element={
            <SearchModal
              projectId={TEST_PROJECT_ID}
              open
              onClose={onClose}
            />
          }
        />
        <Route
          path="/projects/:projectId/docs/:docId"
          element={<LocationSpy />}
        />
      </Routes>,
      { initialEntries: [`/projects/${TEST_PROJECT_ID}`] },
    );

    await user.type(
      screen.getByRole("searchbox", { name: "Search documentation" }),
      "auth",
    );
    const hitBtn = await screen.findByRole("button", {
      name: /Authentication/i,
    });
    await user.click(hitBtn);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("doc-target")).toHaveTextContent(
      `/projects/${TEST_PROJECT_ID}/docs/${TEST_DOC_ID}#section-${TEST_SECTION_ID}`,
    );
  });
});

describe("ReindexCard", () => {
  it("triggers manual reindex (202) and displays confirmation banner", async () => {
    let reindexCalled = false;
    server.use(
      http.post(`${API_URL}/projects/:projectId/reindex`, ({ params }) => {
        reindexCalled = true;
        return HttpResponse.json(
          { status: "accepted", project_id: params.projectId },
          { status: 202 },
        );
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(<ReindexCard project={TEST_PROJECT} />);

    await user.click(screen.getByRole("button", { name: "Reindex search" }));

    expect(
      await screen.findByText(/Search reindex queued/i),
    ).toBeInTheDocument();
    expect(reindexCalled).toBe(true);
  });

  it("renders nothing for Viewer role", () => {
    renderWithProviders(
      <ReindexCard project={{ ...TEST_PROJECT, role: "viewer" }} />,
    );
    expect(
      screen.queryByRole("button", { name: "Reindex search" }),
    ).not.toBeInTheDocument();
  });
});
