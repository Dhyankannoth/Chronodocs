import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { API_URL, getWebhookEndpointUrl } from "../../../api/client";
import { TEST_PROJECT } from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import { WebhookSettingsPanel } from "../index";

describe("WebhookSettingsPanel", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("displays the webhook payload URL, setup checklist, and last synced commit SHA", async () => {
    renderWithProviders(<WebhookSettingsPanel project={TEST_PROJECT} />);

    const urlInput = screen.getByLabelText(/payload url/i) as HTMLInputElement;
    expect(urlInput.value).toBe(getWebhookEndpointUrl(TEST_PROJECT.id));
    expect(screen.getByText("application/json")).toBeInTheDocument();
    expect(screen.getByText(/just the push event/i)).toBeInTheDocument();
    expect(screen.getByText(TEST_PROJECT.default_branch)).toBeInTheDocument();
    expect(
      screen.getByText(TEST_PROJECT.last_synced_commit_sha!.slice(0, 7)),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    await user.click(screen.getByRole("button", { name: /copy url/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(getWebhookEndpointUrl(TEST_PROJECT.id));
    });
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("reveals rotated secret once, clears it on dismiss, and never persists it", async () => {
    const secretValue = "whsec_ephemeral_test_secret_123456";
    const { queryClient } = renderWithProviders(
      <WebhookSettingsPanel project={TEST_PROJECT} />,
    );

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: /generate webhook secret/i }),
    );

    const secretNode = await screen.findByTestId("webhook-secret-value");
    expect(secretNode).toHaveTextContent(secretValue);
    expect(screen.getByText(/shown only once/i)).toBeInTheDocument();

    // Verify secret is never stored in localStorage, sessionStorage, URL, or query cache
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain(secretValue);
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(
      secretValue,
    );

    // Dismiss wipes state and switches button label to Rotate webhook secret
    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(screen.queryByTestId("webhook-secret-value")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /rotate webhook secret/i }),
    ).toBeInTheDocument();
  });

  it("shows an error banner when rotating the secret fails", async () => {
    server.use(
      http.post(`${API_URL}/projects/:projectId/webhook-secret`, () =>
        HttpResponse.json(
          { detail: "Only project owners can rotate webhook secrets" },
          { status: 403 },
        ),
      ),
    );

    renderWithProviders(<WebhookSettingsPanel project={TEST_PROJECT} />);

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: /generate webhook secret/i }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /only the project owner/i,
    );
  });
});
