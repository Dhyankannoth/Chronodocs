import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { API_URL, getOAuthLinkUrl, getOAuthLoginUrl } from "../../../api/client";
import { TEST_USER } from "../../../test/fixtures";
import { server } from "../../../test/handlers";
import { renderWithProviders } from "../../../test/render";
import { AccountSettingsPage, LoginPage } from "../index";

describe("LoginPage", () => {
  it("renders GitHub and Google OAuth links when unauthenticated", async () => {
    server.use(
      http.get(`${API_URL}/auth/me`, () =>
        HttpResponse.json({ detail: "Not authenticated" }, { status: 401 }),
      ),
    );

    renderWithProviders(<LoginPage />, {
      initialEntries: ["/login"],
      routePath: "/login",
    });

    const githubLink = await screen.findByRole("link", {
      name: /continue with github/i,
    });
    const googleLink = screen.getByRole("link", {
      name: /continue with google/i,
    });

    expect(githubLink).toHaveAttribute("href", getOAuthLoginUrl("github"));
    expect(googleLink).toHaveAttribute("href", getOAuthLoginUrl("google"));
  });

  it("redirects to /projects when user is already signed in", async () => {
    renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/projects" element={<div>Projects destination</div>} />
      </Routes>,
      { initialEntries: ["/login"] },
    );

    expect(await screen.findByText("Projects destination")).toBeInTheDocument();
  });
});

describe("AccountSettingsPage", () => {
  it("shows profile details, linked banner for ?linked=github, and cleans URL", async () => {
    const replaceSpy = vi.spyOn(window.history, "replaceState");

    renderWithProviders(<AccountSettingsPage />, {
      initialEntries: ["/settings?linked=github"],
      routePath: "/settings",
    });

    expect(await screen.findByText(TEST_USER.name)).toBeInTheDocument();
    expect(screen.getByText(TEST_USER.email)).toBeInTheDocument();
    expect(screen.getByText("12,450")).toBeInTheDocument();

    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent(/github account linked/i);

    expect(replaceSpy).toHaveBeenCalledWith({}, "", window.location.pathname);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /dismiss message/i }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    replaceSpy.mockRestore();
  });

  it("shows link button only for unlinked providers", async () => {
    renderWithProviders(<AccountSettingsPage />, {
      initialEntries: ["/settings"],
      routePath: "/settings",
    });

    const linkGoogle = await screen.findByRole("link", { name: /link google/i });
    expect(linkGoogle).toHaveAttribute("href", getOAuthLinkUrl("google"));
    expect(
      screen.queryByRole("link", { name: /link github/i }),
    ).not.toBeInTheDocument();
  });

  it("logs out and navigates to /login", async () => {
    let logoutCalled = false;
    server.use(
      http.post(`${API_URL}/auth/logout`, () => {
        logoutCalled = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    renderWithProviders(
      <Routes>
        <Route path="/settings" element={<AccountSettingsPage />} />
        <Route path="/login" element={<div>Login destination</div>} />
      </Routes>,
      { initialEntries: ["/settings"] },
    );

    const signOutButton = await screen.findByRole("button", { name: /sign out/i });
    const user = userEvent.setup();
    await user.click(signOutButton);

    await waitFor(() => {
      expect(logoutCalled).toBe(true);
    });
    expect(await screen.findByText("Login destination")).toBeInTheDocument();
  });
});
