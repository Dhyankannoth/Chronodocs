import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowUpRight, Link2, Loader2, LogOut } from "lucide-react";
import { getOAuthLinkUrl } from "../../api/client";
import type { OAuthProviderName } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { getInitials } from "../../lib/rbac";
import { AlertBanner } from "../../components/ui";

const PROVIDERS: { id: OAuthProviderName; label: string; description: string }[] = [
  {
    id: "github",
    label: "GitHub",
    description: "Sign in with GitHub and connect repositories",
  },
  {
    id: "google",
    label: "Google",
    description: "Sign in with your Google account",
  },
];

function isValidProvider(value: string | null): value is OAuthProviderName {
  return value === "github" || value === "google";
}

function providerLabel(provider: OAuthProviderName): string {
  return provider === "github" ? "GitHub" : "Google";
}

export function AccountSettingsPage() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [linkedNotice, setLinkedNotice] = useState<OAuthProviderName | null>(null);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const linked = params.get("linked");
    if (isValidProvider(linked)) {
      setLinkedNotice(linked);
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [location.search]);

  async function handleSignOut() {
    setLogoutError(null);
    setIsSigningOut(true);
    try {
      await logout();
      navigate("/login");
    } catch (err) {
      setLogoutError(err instanceof Error ? err.message : "Could not sign out.");
      setIsSigningOut(false);
    }
  }

  if (!user) return null;

  const linkedSet = new Set(user.linked_providers.map((p) => p.toLowerCase()));
  const linkedCount = user.linked_providers.length;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      <div className="border-b border-hairline pb-8">
        <h1 className="text-[36px] leading-[1.1] font-medium tracking-[-0.04em] text-ink-display">
          Account settings
        </h1>
        <p className="mt-2 text-sm text-slate-300">
          Manage your profile, token balance, and linked sign-in providers
        </p>
      </div>

      {linkedNotice && (
        <AlertBanner
          tone="success"
          className="mt-6"
          onDismiss={() => setLinkedNotice(null)}
        >
          {providerLabel(linkedNotice)} account linked successfully.
        </AlertBanner>
      )}

      {logoutError && (
        <AlertBanner
          tone="error"
          className="mt-6"
          onDismiss={() => setLogoutError(null)}
        >
          {logoutError}
        </AlertBanner>
      )}

      <div className="mt-8 space-y-6">
        <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-base font-medium text-white">Profile</h2>
                  <span className="usage-bento-pill inline-flex shrink-0 items-center rounded-full px-3 py-1 font-mono text-xs text-slate-300 tabular-nums">
                    {linkedCount} {linkedCount === 1 ? "provider" : "providers"}
                  </span>
                </div>

                <div className="mt-6 flex min-w-0 items-center gap-4">
                  <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] text-sm font-medium text-white">
                    {getInitials(user.name)}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-base font-medium text-white">
                      {user.name}
                    </p>
                    <p className="mt-1 truncate text-sm text-slate-300">
                      {user.email}
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-4">
                <span className="text-xs text-slate-400">
                  Linked sign-in methods
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {user.linked_providers.length > 0 ? (
                    user.linked_providers.map((provider) => (
                      <span
                        key={provider}
                        className="usage-bento-pill inline-flex items-center gap-2 rounded-full px-3 py-1 font-mono text-xs text-sky-200"
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-sky-400"
                          aria-hidden="true"
                        />
                        <span>
                          {isValidProvider(provider.toLowerCase())
                            ? providerLabel(
                                provider.toLowerCase() as OAuthProviderName,
                              )
                            : provider}
                        </span>
                      </span>
                    ))
                  ) : (
                    <span className="usage-bento-pill inline-flex items-center rounded-full px-3 py-1 font-mono text-xs text-slate-400">
                      No providers linked
                    </span>
                  )}
                </div>
              </div>
            </section>
          </div>

          <div className="min-w-0 lg:col-span-5">
            <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-base font-medium text-white">
                    Token balance
                  </h2>
                  <span className="usage-bento-pill inline-flex shrink-0 items-center gap-2 rounded-full px-3 py-1 font-mono text-xs text-sky-200">
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-sky-400"
                      aria-hidden="true"
                    />
                    <span>Available</span>
                  </span>
                </div>

                <div className="mt-6">
                  <div className="flex items-baseline gap-2 tabular-nums">
                    <span className="text-[36px] leading-none font-medium tracking-[-0.03em] text-white">
                      {user.token_balance.toLocaleString()}
                    </span>
                    <span className="font-mono text-xs text-slate-400">
                      tokens
                    </span>
                  </div>
                  <p className="mt-3 text-xs leading-5 text-slate-400">
                    Available for documentation generation and sync updates
                  </p>
                </div>
              </div>

              <div className="mt-6 border-t border-white/[0.08] pt-4">
                <Link
                  to="/usage"
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-300 transition-colors duration-[150ms] ease-signature hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                >
                  <span>View usage</span>
                  <ArrowUpRight
                    className="h-4 w-4"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </Link>
              </div>
            </section>
          </div>
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <section className="usage-bento-card min-w-0 p-6">
              <div>
                <h2 className="text-base font-medium text-white">
                  Connected providers
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Link another provider so you can sign in using either account
                </p>
              </div>

              <ul className="mt-6 divide-y divide-white/[0.08]">
                {PROVIDERS.map((provider) => {
                  const isLinked = linkedSet.has(provider.id);
                  return (
                    <li
                      key={provider.id}
                      className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                            isLinked ? "bg-sky-400" : "bg-slate-600"
                          }`}
                          aria-hidden="true"
                        />
                        <div>
                          <p className="text-sm font-medium text-white">
                            {provider.label}
                          </p>
                          <p className="mt-1 text-xs text-slate-400">
                            {provider.description}
                          </p>
                        </div>
                      </div>
                      {isLinked ? (
                        <span className="usage-bento-pill inline-flex shrink-0 items-center gap-2 self-start rounded-full px-3 py-1 font-mono text-xs text-sky-200 sm:self-auto">
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-sky-400"
                            aria-hidden="true"
                          />
                          <span>Connected</span>
                        </span>
                      ) : (
                        <a
                          href={getOAuthLinkUrl(provider.id)}
                          className="inline-flex h-9 shrink-0 items-center justify-center gap-2 self-start rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white whitespace-nowrap transition-[background-color,border-color,color] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 sm:self-auto"
                        >
                          <Link2
                            className="h-4 w-4"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span>Link {provider.label}</span>
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>

          <div className="min-w-0 lg:col-span-5">
            <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6">
              <div>
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-base font-medium text-white">Session</h2>
                  <span className="usage-bento-pill inline-flex shrink-0 items-center gap-2 rounded-full px-3 py-1 font-mono text-xs text-slate-200">
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-sky-400"
                      aria-hidden="true"
                    />
                    <span>Active</span>
                  </span>
                </div>
                <p className="mt-3 text-xs leading-5 text-slate-400">
                  Sign out of Chronodoc on this device
                </p>
              </div>

              <div className="mt-6 border-t border-white/[0.08] pt-4">
                <button
                  type="button"
                  disabled={isSigningOut}
                  aria-busy={isSigningOut || undefined}
                  onClick={handleSignOut}
                  className="inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white whitespace-nowrap transition-[background-color,border-color,color,opacity] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isSigningOut ? (
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  ) : (
                    <LogOut
                      className="h-4 w-4"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  )}
                  <span>Sign out</span>
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
