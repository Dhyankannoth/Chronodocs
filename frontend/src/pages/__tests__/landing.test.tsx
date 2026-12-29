import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { API_URL } from "../../api/client";
import { server } from "../../test/handlers";
import { renderWithProviders } from "../../test/render";
import { LandingPage } from "../LandingPage";

describe("LandingPage", () => {
  it("renders scoped Chronodoc hero and routes CTAs to /login when signed out", async () => {
    server.use(
      http.get(`${API_URL}/auth/me`, () =>
        HttpResponse.json({ detail: "Not authenticated" }, { status: 401 }),
      ),
    );

    const { container } = renderWithProviders(<LandingPage />, {
      initialEntries: ["/"],
      routePath: "/",
    });

    expect(container.querySelector(".navigation-and-hero-root")).toBeTruthy();
    expect(
      await screen.findByRole("heading", {
        name: "Living Docs Synced to Your Code",
        level: 1,
      }),
    ).toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Login" })).toHaveAttribute(
      "href",
      "/login",
    );
    expect(screen.getByRole("link", { name: "Get Started" })).toHaveAttribute(
      "href",
      "/login",
    );
    expect(
      screen.getByRole("link", { name: /Start with GitHub/i }),
    ).toHaveAttribute("href", "/login");
  });

  it("routes CTAs to /projects when signed in", async () => {
    renderWithProviders(<LandingPage />, {
      initialEntries: ["/"],
      routePath: "/",
    });

    expect(
      await screen.findByRole("link", { name: "Open App" }),
    ).toHaveAttribute("href", "/projects");
    expect(screen.getByRole("link", { name: "Usage" })).toHaveAttribute(
      "href",
      "/usage",
    );
    expect(
      screen.getByRole("link", { name: /Open Workspace/i }),
    ).toHaveAttribute("href", "/projects");
  });

  it("copies CLI command, reveals mega-menu on hover, and filters search dialog", async () => {
    renderWithProviders(<LandingPage />, {
      initialEntries: ["/"],
      routePath: "/",
    });

    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);

    // Copy CLI command action
    const copyButton = await screen.findByRole("button", {
      name: /docker compose up --build/i,
    });
    await user.click(copyButton);
    expect(writeText).toHaveBeenCalledWith("docker compose up --build");
    expect(screen.getAllByText(/Copied!/i).length).toBeGreaterThan(0);

    // Hover mega-menu tab
    const workflowTab = screen.getByRole("button", { name: "Workflow" });
    await user.hover(workflowTab);
    expect(workflowTab).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Pending Updates Queue")).toBeVisible();

    // Open search modal, filter, and close with Escape
    await user.click(screen.getByRole("button", { name: "Search (Command+K)" }));
    const dialog = screen.getByRole("dialog", { name: "Search Chronodoc" });
    const searchInput = within(dialog).getByPlaceholderText("Search Chronodoc");
    await user.type(searchInput, "sync");
    expect(
      within(dialog).getByText("Pending updates & unified diff review"),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Search Chronodoc" }),
    ).not.toBeInTheDocument();
  });
});
