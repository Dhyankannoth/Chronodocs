import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Outlet, Route, Routes } from "react-router-dom";
import { API_URL } from "../../../api/client";
import type { DocumentWithSectionsOut, ProjectOut, SectionOut } from "../../../api/types";
import {
  TEST_DOC_ID,
  TEST_DOC_LIST_ITEM,
  TEST_DOC_WITH_SECTIONS,
  TEST_PROJECT,
  TEST_PROJECT_ID,
  TEST_REVISIONS,
  TEST_SECTION_1,
  TEST_SECTION_2,
} from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import { DocumentsWorkspace, type DocumentsWorkspaceProps } from "../index";

function renderWorkspace({
  project = TEST_PROJECT,
  initialEntry = `/projects/${TEST_PROJECT_ID}/docs/${TEST_DOC_ID}`,
  workspaceProps = {},
}: {
  project?: ProjectOut;
  initialEntry?: string;
  workspaceProps?: DocumentsWorkspaceProps;
} = {}) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/projects/:projectId"
        element={<Outlet context={{ project }} />}
      >
        <Route
          path="docs"
          element={<DocumentsWorkspace {...workspaceProps} />}
        />
        <Route
          path="docs/:docId"
          element={<DocumentsWorkspace {...workspaceProps} />}
        />
      </Route>
      <Route path="*" element={<div data-testid="fallback" />} />
    </Routes>,
    { initialEntries: [initialEntry] },
  );
}

describe("DocumentsWorkspace", () => {
  it("renders empty state with create, import, and generate banner when no documents exist", async () => {
    server.use(
      http.get(`${API_URL}/projects/:projectId/documents`, () =>
        HttpResponse.json([]),
      ),
    );

    renderWorkspace({
      initialEntry: `/projects/${TEST_PROJECT_ID}/docs`,
      workspaceProps: {
        generateBanner: (p) => <div>Generate docs for {p.name}</div>,
      },
    });

    expect(await screen.findByText("No documents yet")).toBeInTheDocument();
    expect(screen.getByText(`Generate docs for ${TEST_PROJECT.name}`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create document" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Import Markdown/i }).length).toBeGreaterThanOrEqual(1);
  });

  it("auto-navigates to the first document when no docId is in the URL", async () => {
    renderWorkspace({
      initialEntry: `/projects/${TEST_PROJECT_ID}/docs`,
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: TEST_DOC_WITH_SECTIONS.title }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Authentication" })).toBeInTheDocument();
  });

  it("creates a document and displays inline error on 409 duplicate slug", async () => {
    const user = userEvent.setup();
    let createCalls = 0;

    server.use(
      http.post(`${API_URL}/projects/:projectId/documents`, async ({ request }) => {
        createCalls += 1;
        const body = (await request.json()) as { title: string; slug?: string };
        if (createCalls === 1) {
          return HttpResponse.json(
            { detail: "A document with slug 'api-reference' already exists." },
            { status: 409 },
          );
        }
        return HttpResponse.json(
          {
            id: "created-doc-id",
            project_id: TEST_PROJECT_ID,
            title: body.title,
            slug: body.slug ?? "webhooks-guide",
            created_at: "2026-12-25T00:00:00Z",
          },
          { status: 201 },
        );
      }),
    );

    renderWorkspace();
    await screen.findByRole("heading", { level: 1, name: "API Reference" });

    await user.click(screen.getByRole("button", { name: /New document/i }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Title"), "API Reference");
    await user.click(within(dialog).getByRole("button", { name: "Create document" }));

    expect(
      await within(dialog).findByText(/already exists/i),
    ).toBeInTheDocument();

    const slugInput = within(dialog).getByLabelText("Slug");
    await user.clear(slugInput);
    await user.type(slugInput, "webhooks-guide");
    await user.click(within(dialog).getByRole("button", { name: "Create document" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(createCalls).toBe(2);
  });

  it("imports multiple markdown files, validates extensions client-side, and handles 413/415 server errors", async () => {
    const user = userEvent.setup();
    const importedDoc: DocumentWithSectionsOut = {
      ...TEST_DOC_WITH_SECTIONS,
      id: "imported-doc-1",
      title: "Imported Guide",
      slug: "imported-guide",
    };

    let attempt = 0;
    server.use(
      http.get(`${API_URL}/projects/:projectId/documents/:docId`, ({ params }) => {
        if (params.docId === importedDoc.id) {
          return HttpResponse.json(importedDoc);
        }
        return HttpResponse.json(TEST_DOC_WITH_SECTIONS);
      }),
      http.post(`${API_URL}/projects/:projectId/documents/import`, async () => {
        attempt += 1;
        if (attempt === 1) {
          return HttpResponse.json(
            { detail: "File exceeds 2 MB limit." },
            { status: 413 },
          );
        }
        if (attempt === 2) {
          return HttpResponse.json(
            { detail: "Unsupported media type." },
            { status: 415 },
          );
        }
        return HttpResponse.json([importedDoc], { status: 201 });
      }),
    );

    renderWorkspace();
    await screen.findByRole("heading", { level: 1, name: "API Reference" });

    await user.click(screen.getByRole("button", { name: /Import Markdown/i }));
    const dialog = screen.getByRole("dialog");
    const fileInput = within(dialog).getByLabelText("Choose Markdown files");

    // Client-side extension rejection
    const badFile = new File(["hello"], "notes.txt", { type: "text/plain" });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(
      await within(dialog).findByText(/only \.md and \.markdown files are allowed/i),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Import" })).toBeDisabled();

    // Valid multi-file selection
    const md1 = new File(["# One\nHello"], "one.md", { type: "text/markdown" });
    const md2 = new File(["# Two\nWorld"], "two.markdown", { type: "text/markdown" });
    fireEvent.change(fileInput, { target: { files: [md1, md2] } });

    expect(within(dialog).getByText("one.md")).toBeInTheDocument();
    expect(within(dialog).getByText("two.markdown")).toBeInTheDocument();

    // Server 413 error
    await user.click(within(dialog).getByRole("button", { name: "Import 2 files" }));
    expect(await within(dialog).findByText(/exceeds 2 MB limit/i)).toBeInTheDocument();

    // Server 415 error
    await user.click(within(dialog).getByRole("button", { name: "Import 2 files" }));
    expect(await within(dialog).findByText(/Unsupported media type/i)).toBeInTheDocument();

    // Happy path
    await user.click(within(dialog).getByRole("button", { name: "Import 2 files" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Imported Guide" }),
    ).toBeInTheDocument();
  });

  it("edits a section and toggles sync_mode without sending content", async () => {
    const user = userEvent.setup();
    const patchBodies: Array<Record<string, unknown>> = [];

    server.use(
      http.patch(
        `${API_URL}/projects/:projectId/sections/:sectionId`,
        async ({ request, params }) => {
          const body = (await request.json()) as Record<string, unknown>;
          patchBodies.push(body);
          const base: SectionOut =
            params.sectionId === TEST_SECTION_2.id ? TEST_SECTION_2 : TEST_SECTION_1;
          return HttpResponse.json({
            ...base,
            ...body,
            version: body.content !== undefined ? base.version + 1 : base.version,
          });
        },
      ),
    );

    renderWorkspace();
    await screen.findByRole("heading", { level: 2, name: "Authentication" });

    // Quick toggle sync_mode must PATCH without content
    await user.click(
      screen.getByRole("button", { name: "Toggle sync mode for Authentication" }),
    );
    await waitFor(() => {
      expect(patchBodies.length).toBe(1);
    });
    expect(patchBodies[0]).toEqual({ sync_mode: "manual" });
    expect("content" in patchBodies[0]).toBe(false);

    // Edit section content and save
    await user.click(screen.getByRole("button", { name: "Edit Authentication" }));
    const textarea = screen.getByLabelText("Content");
    await user.clear(textarea);
    await user.type(textarea, "Updated auth instructions.");
    await user.click(screen.getByRole("button", { name: "Save section" }));

    await waitFor(() => {
      expect(patchBodies.length).toBe(2);
    });
    expect(patchBodies[1]).toEqual({
      content: "Updated auth instructions.",
      expected_version: TEST_SECTION_1.version,
    });
  });

  it("preserves user draft on 409 OCC conflict and retries with current_version", async () => {
    const user = userEvent.setup();
    const patchBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;

    server.use(
      http.patch(
        `${API_URL}/projects/:projectId/sections/:sectionId`,
        async ({ request }) => {
          attempt += 1;
          const body = (await request.json()) as Record<string, unknown>;
          patchBodies.push(body);

          if (attempt === 1) {
            return HttpResponse.json(
              {
                detail: {
                  message: "Section was modified by another user.",
                  current_version: 5,
                  current_content: "Server latest v5 content.",
                },
              },
              { status: 409 },
            );
          }

          return HttpResponse.json({
            ...TEST_SECTION_1,
            content: String(body.content),
            version: 6,
          });
        },
      ),
    );

    renderWorkspace();
    await screen.findByRole("heading", { level: 2, name: "Authentication" });

    await user.click(screen.getByRole("button", { name: "Edit Authentication" }));
    const textarea = screen.getByLabelText("Content");
    await user.clear(textarea);
    await user.type(textarea, "My preserved local draft.");
    await user.click(screen.getByRole("button", { name: "Save section" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Version conflict")).toBeInTheDocument();
    expect(within(dialog).getByText("v5")).toBeInTheDocument();
    expect(within(dialog).getByText("Server latest v5 content.")).toBeInTheDocument();
    expect(within(dialog).getByText("My preserved local draft.")).toBeInTheDocument();

    // Retry with overwrite using conflict.current_version (5)
    await user.click(
      within(dialog).getByRole("button", { name: "Overwrite with my draft" }),
    );

    await waitFor(() => {
      expect(patchBodies.length).toBe(2);
    });
    expect(patchBodies[0]).toEqual({
      content: "My preserved local draft.",
      expected_version: TEST_SECTION_1.version,
    });
    expect(patchBodies[1]).toEqual({
      content: "My preserved local draft.",
      expected_version: 5,
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("opens revision history drawer, toggles diff, and restores a revision", async () => {
    const user = userEvent.setup();
    const restoreSpy = vi.fn();

    server.use(
      http.post(
        `${API_URL}/projects/:projectId/sections/:sectionId/revisions/:revisionId/restore`,
        ({ params }) => {
          restoreSpy(params.revisionId);
          return HttpResponse.json({
            ...TEST_SECTION_1,
            content: TEST_REVISIONS[0].content,
            version: TEST_SECTION_1.version + 1,
          });
        },
      ),
    );

    renderWorkspace();
    await screen.findByRole("heading", { level: 2, name: "Authentication" });

    await user.click(screen.getByRole("button", { name: "History for Authentication" }));
    const drawer = await screen.findByRole("dialog", {
      name: "Revision history for Authentication",
    });

    expect(await within(drawer).findByText("Import")).toBeInTheDocument();
    expect(within(drawer).getByText("Manual")).toBeInTheDocument();
    expect(within(drawer).getByText(TEST_REVISIONS[0].content)).toBeInTheDocument();

    // Toggle diff view on the older import revision
    const diffButtons = within(drawer).getAllByRole("button", { name: "Diff" });
    await user.click(diffButtons[1]);
    expect(within(drawer).getByRole("button", { name: "Hide diff" })).toBeInTheDocument();

    // Restore the older import revision (sorted newest first, so index 1)
    const restoreButtons = within(drawer).getAllByRole("button", { name: "Restore" });
    await user.click(restoreButtons[1]);

    await waitFor(() => {
      expect(restoreSpy).toHaveBeenCalledWith(TEST_REVISIONS[0].id);
    });
    expect(
      await within(drawer).findByText(/Restored section to version v3/i),
    ).toBeInTheDocument();
  });

  it("hides all write controls for viewer role", async () => {
    const user = userEvent.setup();
    const viewerProject: ProjectOut = { ...TEST_PROJECT, role: "viewer" };

    server.use(
      http.get(`${API_URL}/projects/:projectId/documents`, () =>
        HttpResponse.json([TEST_DOC_LIST_ITEM]),
      ),
    );

    renderWorkspace({ project: viewerProject });
    await screen.findByRole("heading", { level: 1, name: "API Reference" });

    // No document creation/import/edit/delete
    expect(screen.queryByRole("button", { name: /New document/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Import Markdown/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();

    // No section edit/delete/reorder/sync-toggle/add
    expect(screen.queryByRole("button", { name: /Edit Authentication/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete Authentication/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Move Authentication/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Toggle sync mode/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add section/i })).not.toBeInTheDocument();

    // History is read-only: no Restore button inside drawer
    await user.click(screen.getByRole("button", { name: "History for Authentication" }));
    const drawer = await screen.findByRole("dialog", {
      name: "Revision history for Authentication",
    });
    await within(drawer).findByText("Import");
    expect(within(drawer).queryByRole("button", { name: /Restore/i })).not.toBeInTheDocument();
  });

  it("consolidates section options once in the top toolbar and updates targets when switching sections", async () => {
    const user = userEvent.setup();

    renderWorkspace({
      workspaceProps: {
        regenerateButton: (_project, section) => (
          <button type="button">Regenerate {section.heading}</button>
        ),
      },
    });

    await screen.findByRole("heading", { level: 2, name: "Authentication" });
    expect(screen.getByRole("heading", { level: 2, name: "Rate limits" })).toBeInTheDocument();

    const actionsBar = screen.getByTestId("doc-actions-bar");

    // Controls appear once at the top instead of repeating on each section
    expect(screen.getAllByRole("button", { name: /^History for /i })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Toggle sync mode for /i })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Regenerate /i })).toHaveLength(1);
    expect(within(actionsBar).getByText("v2")).toBeInTheDocument();
    expect(within(actionsBar).getByRole("button", { name: "Edit Authentication" })).toBeInTheDocument();
    expect(within(actionsBar).getByRole("button", { name: "History for Authentication" })).toBeInTheDocument();
    expect(within(actionsBar).getByRole("button", { name: "Regenerate Authentication" })).toBeInTheDocument();

    // Switching the target section updates the single top options bar
    await user.selectOptions(
      within(actionsBar).getByLabelText("Target section"),
      TEST_SECTION_2.id,
    );

    expect(within(actionsBar).getByText("v1")).toBeInTheDocument();
    expect(within(actionsBar).getByRole("button", { name: "Edit Rate limits" })).toBeInTheDocument();
    expect(within(actionsBar).getByRole("button", { name: "History for Rate limits" })).toBeInTheDocument();
    expect(within(actionsBar).getByRole("button", { name: "Regenerate Rate limits" })).toBeInTheDocument();
    expect(within(actionsBar).getByRole("button", { name: "Toggle sync mode for Rate limits" })).toBeInTheDocument();
  });

  it("opens the Options popup on hover and click and closes on Escape", async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await screen.findByRole("heading", { level: 1, name: "API Reference" });

    const optionsButton = screen.getByRole("button", { name: "Options" });
    const actionsBar = screen.getByTestId("doc-actions-bar");
    const popup = screen.getByTestId("doc-options-popup");

    expect(optionsButton).toHaveAttribute("aria-expanded", "false");
    expect(popup).toHaveClass("opacity-0");

    // Hover opens popup
    fireEvent.mouseEnter(actionsBar);
    expect(optionsButton).toHaveAttribute("aria-expanded", "true");
    expect(popup).toHaveClass("opacity-100");

    // Escape closes popup
    fireEvent.keyDown(window, { key: "Escape" });
    expect(optionsButton).toHaveAttribute("aria-expanded", "false");
    expect(popup).toHaveClass("opacity-0");

    // Click toggles popup open
    await user.click(optionsButton);
    expect(optionsButton).toHaveAttribute("aria-expanded", "true");
    expect(popup).toHaveClass("opacity-100");
  });

  it("switches document reading theme presets and persists selection to localStorage", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("chronodoc.docs.theme");

    renderWorkspace();
    await screen.findByRole("heading", { level: 1, name: "API Reference" });

    const surface = screen.getByTestId("doc-viewer-surface");
    expect(surface).toHaveAttribute("data-doc-theme", "obsidian");

    const themeButton = screen.getByRole("button", { name: "Reading theme" });
    await user.click(themeButton);

    const midnightItem = screen.getByRole("menuitemradio", { name: /Midnight/i });
    await user.click(midnightItem);
    expect(surface).toHaveAttribute("data-doc-theme", "midnight");
    expect(window.localStorage.getItem("chronodoc.docs.theme")).toBe("midnight");

    await user.click(themeButton);
    const paperItem = screen.getByRole("menuitemradio", { name: /Warm Paper/i });
    await user.click(paperItem);
    expect(surface).toHaveAttribute("data-doc-theme", "paper");

    await user.click(themeButton);
    const nordItem = screen.getByRole("menuitemradio", { name: /Nordic/i });
    await user.click(nordItem);
    expect(surface).toHaveAttribute("data-doc-theme", "nord");

    await user.click(themeButton);
    const sepiaItem = screen.getByRole("menuitemradio", { name: /Sepia/i });
    await user.click(sepiaItem);
    expect(surface).toHaveAttribute("data-doc-theme", "sepia");

    window.localStorage.removeItem("chronodoc.docs.theme");
  });

  it("syncs document rail theme, renders nested collapsible folders in order, and tracks active section on scroll", async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem("chronodoc.docs.theme");

    const nestedDocs = [
      {
        id: "doc-f10",
        title: "Docs / Features / 10 Scale",
        slug: "docs-features-10-scale",
        created_at: "2026-12-02T12:00:00Z",
      },
      {
        id: TEST_DOC_ID,
        title: "Docs / Features / README",
        slug: "docs-features-readme",
        created_at: "2026-12-02T12:00:00Z",
      },
      {
        id: "doc-adr-deep",
        title: "Docs / Adr / Deep / 01 Auth Decision",
        slug: "docs-adr-deep-01-auth-decision",
        created_at: "2026-12-02T12:00:00Z",
      },
    ];

    server.use(
      http.get(`${API_URL}/projects/:projectId/documents`, () =>
        HttpResponse.json(nestedDocs),
      ),
    );

    renderWorkspace({ initialEntry: `/projects/${TEST_PROJECT_ID}/docs/${TEST_DOC_ID}` });
    await screen.findByRole("heading", { level: 1, name: "API Reference" });

    const rail = screen.getByTestId("doc-rail");
    const surface = screen.getByTestId("doc-viewer-surface");
    expect(rail).toHaveAttribute("data-doc-theme", "obsidian");

    // Theme changes sync to the rail as well
    await user.click(screen.getByRole("button", { name: "Reading theme" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Midnight/i }));
    expect(surface).toHaveAttribute("data-doc-theme", "midnight");
    expect(rail).toHaveAttribute("data-doc-theme", "midnight");

    await user.click(screen.getByRole("button", { name: "Reading theme" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Warm Paper/i }));
    expect(surface).toHaveAttribute("data-doc-theme", "paper");
    expect(rail).toHaveAttribute("data-doc-theme", "paper");

    // Nested folders render in order with leaf file names
    const links = within(rail).getAllByRole("link");
    expect(links.map((el) => el.textContent?.trim())).toEqual([
      "01 Auth Decision",
      "README",
      "10 Scale",
    ]);

    // Collapsing a folder hides its descendants
    const adrToggle = within(rail).getByRole("button", { name: /^Adr/i });
    await user.click(adrToggle);
    expect(adrToggle).toHaveAttribute("aria-expanded", "false");
    expect(within(rail).queryByRole("link", { name: "01 Auth Decision" })).not.toBeInTheDocument();

    // Expanding brings it back
    await user.click(adrToggle);
    expect(adrToggle).toHaveAttribute("aria-expanded", "true");
    expect(within(rail).getByRole("link", { name: "01 Auth Decision" })).toBeInTheDocument();

    // Scrollspy updates the active section in the rail and Options selector
    const sec1El = document.getElementById(`section-${TEST_SECTION_1.id}`)!;
    const sec2El = document.getElementById(`section-${TEST_SECTION_2.id}`)!;
    const rectSpy1 = vi.spyOn(sec1El, "getBoundingClientRect").mockReturnValue({
      top: -260,
      bottom: -40,
      left: 0,
      right: 800,
      width: 800,
      height: 220,
      x: 0,
      y: -260,
      toJSON: () => ({}),
    });
    const rectSpy2 = vi.spyOn(sec2El, "getBoundingClientRect").mockReturnValue({
      top: 90,
      bottom: 400,
      left: 0,
      right: 800,
      width: 800,
      height: 310,
      x: 0,
      y: 90,
      toJSON: () => ({}),
    });

    const origScrollY = window.scrollY;
    Object.defineProperty(window, "scrollY", { value: 300, configurable: true });
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        cb(0);
        return 1;
      });

    fireEvent.scroll(window);

    await waitFor(() => {
      expect(
        within(rail).getByRole("button", { name: "Rate limits" }),
      ).toHaveAttribute("aria-current", "location");
    });
    expect(screen.getByLabelText("Target section")).toHaveValue(TEST_SECTION_2.id);

    rafSpy.mockRestore();
    rectSpy1.mockRestore();
    rectSpy2.mockRestore();
    Object.defineProperty(window, "scrollY", { value: origScrollY, configurable: true });
    window.localStorage.removeItem("chronodoc.docs.theme");
  });
});
