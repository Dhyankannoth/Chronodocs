import { describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { API_URL } from "../../../api/client";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import { UsageDashboardPage } from "../index";

describe("UsageDashboardPage", () => {
  it("renders budget bar, breakdown, daily chart, recommendations, and expandable file receipts", async () => {
    renderWithProviders(<UsageDashboardPage />, {
      initialEntries: ["/usage"],
      routePath: "/usage",
    });

    expect(await screen.findByRole("heading", { name: "Usage" })).toBeInTheDocument();
    expect(await screen.findByText("44,000")).toBeInTheDocument();
    expect(screen.getByText(/Enough for 1 full repo generation/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Where tokens went" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Usage over time" })).toBeInTheDocument();
    expect(screen.getByText("API Reference was your largest cost")).toBeInTheDocument();

    const runButton = await screen.findByRole("button", {
      name: /Generated 2 docs from 3 files/i,
    });
    expect(runButton).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("backend/app/main.py")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(runButton);
    expect(runButton).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("backend/app/main.py")).toBeInTheDocument();
    expect(screen.getByText("2,400 tokens")).toBeInTheDocument();
    expect(screen.getByText("Repository plan")).toBeInTheDocument();
  });

  it("filters activity receipts by action type and switches 14d/30d chart range", async () => {
    renderWithProviders(<UsageDashboardPage />, {
      initialEntries: ["/usage"],
      routePath: "/usage",
    });

    const user = userEvent.setup();
    const btn30d = await screen.findByRole("button", { name: "30d" });
    await user.click(btn30d);
    expect(await screen.findByRole("button", { name: "30d" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const actionSelect = screen.getByLabelText("Filter usage by action");
    await user.selectOptions(actionSelect, "section_regen");

    expect(
      await screen.findByText(/Refreshed section "Authentication" in API Reference/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Generated 2 docs from 3 files/i)).not.toBeInTheDocument();
  });

  it("shows calm zero-usage empty states for new users", async () => {
    server.use(
      http.get(`${API_URL}/usage/summary`, () =>
        HttpResponse.json({
          token_balance: 50000,
          reserved_tokens: 0,
          total_granted: 50000,
          total_spent: 0,
          full_gen_cap: 25000,
          section_regen_cap: 4000,
          window_days: 14,
          by_action: [
            { action: "full_gen", label: "Full repo generation", tokens_used: 0, run_count: 0 },
            { action: "section_regen", label: "Section refresh", tokens_used: 0, run_count: 0 },
            { action: "webhook_sync", label: "Webhook sync", tokens_used: 0, run_count: 0 },
          ],
          by_project: [],
          daily_usage: [{ date: "2026-12-28", tokens_used: 0 }],
          recommendations: [
            {
              id: "zero_spend_onboarding",
              title: "Save tokens on repos that already have docs",
              description: "Import existing Markdown files for 0 tokens.",
              tone: "info",
              action_label: "Go to projects",
              action_path: "/projects",
            },
          ],
        }),
      ),
      http.get(`${API_URL}/usage/activity`, () =>
        HttpResponse.json({
          items: [],
          total: 0,
          limit: 15,
          offset: 0,
          has_more: false,
        }),
      ),
    );

    renderWithProviders(<UsageDashboardPage />, {
      initialEntries: ["/usage"],
      routePath: "/usage",
    });

    expect(await screen.findByText("No token runs yet")).toBeInTheDocument();
    expect(
      screen.getByText("Save tokens on repos that already have docs"),
    ).toBeInTheDocument();
  });

  it("renders interactive 3D pie slices that pin and display details on click", async () => {
    const user = userEvent.setup();
    renderWithProviders(<UsageDashboardPage />, {
      initialEntries: ["/usage"],
      routePath: "/usage",
    });

    const pie = await screen.findByTestId("usage-breakdown-pie");
    const readout = screen.getByTestId("usage-pie-readout");
    expect(readout).toHaveTextContent("6,000 tokens total");

    const slices = within(pie).getAllByRole("button");
    expect(slices).toHaveLength(2);

    const regenSlice = within(pie).getByRole("button", {
      name: /Section refresh: 1,800 tokens \(30%\)/i,
    });
    expect(regenSlice).toHaveAttribute("aria-pressed", "false");

    await user.click(regenSlice);
    expect(regenSlice).toHaveAttribute("aria-pressed", "true");
    expect(readout).toHaveTextContent("Section refresh");
    expect(readout).toHaveTextContent("1,800 (30%)");
    expect(readout).toHaveTextContent("1 run");

    await user.click(regenSlice);
    expect(regenSlice).toHaveAttribute("aria-pressed", "false");
    await user.unhover(regenSlice);
    expect(readout).toHaveTextContent("6,000 tokens total");
  });
});
