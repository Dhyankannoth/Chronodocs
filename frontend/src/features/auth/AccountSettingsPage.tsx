import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Coins, Link2, LogOut } from "lucide-react";
import { getOAuthLinkUrl } from "../../api/client";
import type { OAuthProviderName } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { getInitials } from "../../lib/rbac";
import { AlertBanner, Badge, Button } from "../../components/ui";

const PROVIDERS: { id: OAuthProviderName; label: string; description: string }[] = [
  {
    id: "github",
    label: "GitHub",
    description: "Sign in with GitHub and connect repositories.",
  },
  {
    id: "google",
    label: "Google",
    description: "Sign in with your Google account.",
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

  return (
    <div className="mx-auto max-w-3xl px-6 py-8 md:px-10">
      <div className="border-b border-stone-200 pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          Account settings
        </h1>
        <p className="mt-1 text-sm text-zinc-600">
          Manage your profile, token balance, and linked sign-in providers.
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

      <section className="mt-8 rounded-xl border border-stone-200 bg-white">
        <div className="border-b border-stone-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-zinc-900">Profile</h2>
        </div>
        <div className="divide-y divide-stone-100 px-5">
          <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-3.5">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-stone-200 text-sm font-medium text-zinc-800">
                {getInitials(user.name)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-900">
                  {user.name}
                </p>
                <p className="truncate text-sm text-zinc-600">{user.email}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {user.linked_providers.length > 0 ? (
                user.linked_providers.map((provider) => (
                  <Badge key={provider} tone="teal">
                    {isValidProvider(provider.toLowerCase())
                      ? providerLabel(provider.toLowerCase() as OAuthProviderName)
                      : provider}
                  </Badge>
                ))
              ) : (
                <Badge tone="neutral">No providers linked</Badge>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 py-4">
            <div>
              <p className="text-sm font-medium text-zinc-900">Token balance</p>
              <p className="mt-0.5 text-xs text-zinc-500">
                Available for documentation generation and sync updates.
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-sm font-semibold text-zinc-900 tabular-nums">
              <Coins className="h-4 w-4 text-zinc-500" strokeWidth={1.5} aria-hidden="true" />
              <span>{user.token_balance.toLocaleString()}</span>
              <span className="text-xs font-normal text-zinc-500">tokens</span>
            </div>
          </div>
        </div>
      </section>

      <section className="mt-6 rounded-xl border border-stone-200 bg-white">
        <div className="border-b border-stone-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-zinc-900">Connected providers</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Link another provider so you can sign in using either account.
          </p>
        </div>
        <ul className="divide-y divide-stone-100">
          {PROVIDERS.map((provider) => {
            const isLinked = linkedSet.has(provider.id);
            return (
              <li
                key={provider.id}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-medium text-zinc-900">
                      {provider.label}
                    </p>
                    {isLinked && <Badge tone="green">Connected</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    {provider.description}
                  </p>
                </div>
                {!isLinked && (
                  <a
                    href={getOAuthLinkUrl(provider.id)}
                    className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 self-start rounded-lg border border-stone-200 bg-white px-3 text-xs font-medium text-zinc-900 whitespace-nowrap transition-colors hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:ring-offset-1 sm:self-auto"
                  >
                    <Link2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                    <span>Link {provider.label}</span>
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="mt-6 rounded-xl border border-stone-200 bg-white">
        <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">Session</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Sign out of Chronodoc on this device.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={isSigningOut}
            onClick={handleSignOut}
          >
            <LogOut className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Sign out</span>
          </Button>
        </div>
      </section>
    </div>
  );
}
