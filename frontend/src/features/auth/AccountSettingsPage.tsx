import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Coins, Link2, LogOut } from "lucide-react";
import { getOAuthLinkUrl } from "../../api/client";
import type { OAuthProviderName } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { getInitials } from "../../lib/rbac";
import { AlertBanner, Badge, Button, DS_CARD } from "../../components/ui";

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
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 md:px-10">
      <div className="border-b border-hairline pb-5">
        <p className="text-[11px] font-normal uppercase tracking-[0.22em] text-ink-muted">
          Account
        </p>
        <h1 className="mt-1.5 text-[32px] leading-[1.1] font-medium tracking-[-0.045em] text-ink-display">
          Account settings
        </h1>
        <p className="mt-1 text-[13px] text-ink-secondary">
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

      <section className={`mt-8 ${DS_CARD}`}>
        <div className="border-b border-hairline-subtle px-5 py-3.5">
          <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
            Profile
          </h2>
        </div>
        <div className="divide-y divide-hairline-subtle px-5">
          <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-3.5">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-ui-sm border border-hairline bg-layer-4 text-sm font-medium text-ink-display">
                {getInitials(user.name)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink-display">
                  {user.name}
                </p>
                <p className="truncate text-[13px] text-ink-secondary">
                  {user.email}
                </p>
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

          <div className="flex flex-wrap items-center justify-between gap-4 py-4">
            <div>
              <p className="text-[13px] font-medium text-ink-display">
                Token balance
              </p>
              <p className="mt-0.5 text-xs text-ink-muted">
                Available for documentation generation and sync updates.
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-ui-sm border border-hairline bg-layer-1 px-3 py-1.5 text-sm font-medium text-ink-display tabular-nums">
              <Coins
                className="h-4 w-4 text-accent-teal-solid"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>{user.token_balance.toLocaleString()}</span>
              <span className="text-xs font-normal text-ink-muted">tokens</span>
            </div>
          </div>
        </div>
      </section>

      <section className={`mt-6 ${DS_CARD}`}>
        <div className="border-b border-hairline-subtle px-5 py-3.5">
          <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
            Connected providers
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            Link another provider so you can sign in using either account.
          </p>
        </div>
        <ul className="divide-y divide-hairline-subtle">
          {PROVIDERS.map((provider) => {
            const isLinked = linkedSet.has(provider.id);
            return (
              <li
                key={provider.id}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-[13px] font-medium text-ink-display">
                      {provider.label}
                    </p>
                    {isLinked && <Badge tone="green">Connected</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    {provider.description}
                  </p>
                </div>
                {!isLinked && (
                  <a
                    href={getOAuthLinkUrl(provider.id)}
                    className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 self-start rounded-ui-md border border-hairline bg-layer-4 px-3 text-xs font-medium text-ink-body whitespace-nowrap transition-[background-color,border-color,color] duration-[140ms] ease-signature hover:border-hairline-strong hover:text-ink-display focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 sm:self-auto"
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

      <section className={`mt-6 ${DS_CARD}`}>
        <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
              Session
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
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
