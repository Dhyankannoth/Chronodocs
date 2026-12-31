import { useEffect, useState } from "react";
import { Check, Copy, GitCommitHorizontal, KeyRound, Loader2 } from "lucide-react";
import { ApiError, getWebhookEndpointUrl, rotateWebhookSecret } from "../../api/client";
import type { ProjectOut } from "../../api/types";
import { formatShortSha } from "../../lib/rbac";
import { AlertBanner } from "../../components/ui";

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function getWebhookErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return "Only the project owner can rotate the webhook secret.";
    if (err.status === 429) return "Too many requests. Please wait a moment and try again.";
    if (err.status === 502) return "Upstream service error while rotating the webhook secret.";
    return err.message;
  }
  return err instanceof Error ? err.message : "Could not rotate webhook secret.";
}

export function WebhookSettingsPanel({ project }: { project: ProjectOut }) {
  const endpointUrl = getWebhookEndpointUrl(project.id);

  // Ephemeral secret: stored ONLY in local component state, never persisted or cached.
  const [ephemeralSecret, setEphemeralSecret] = useState<string | null>(null);
  const [hasRotated, setHasRotated] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  useEffect(() => {
    setEphemeralSecret(null);
    setHasRotated(false);
    setError(null);
    setCopiedUrl(false);
    setCopiedSecret(false);
  }, [project.id]);

  async function handleCopyUrl() {
    const ok = await copyText(endpointUrl);
    if (ok) {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    }
  }

  async function handleCopySecret() {
    if (!ephemeralSecret) return;
    const ok = await copyText(ephemeralSecret);
    if (ok) {
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 1800);
    }
  }

  async function handleRotateSecret() {
    setError(null);
    setCopiedSecret(false);
    setIsRotating(true);
    try {
      const result = await rotateWebhookSecret(project.id);
      setEphemeralSecret(result.webhook_secret);
      setHasRotated(true);
    } catch (err) {
      setError(getWebhookErrorMessage(err));
    } finally {
      setIsRotating(false);
    }
  }

  function handleDismissSecret() {
    setEphemeralSecret(null);
    setCopiedSecret(false);
  }

  return (
    <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6">
      <div>
        <div className="flex flex-col gap-3 border-b border-white/[0.08] pb-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-base font-medium text-white">GitHub webhook</h2>
            <p className="mt-1 text-xs text-slate-400">
              Receive push events to keep documentation synchronized with your
              repository
            </p>
          </div>

          <div className="inline-flex shrink-0 items-center gap-2 text-xs text-slate-400">
            <GitCommitHorizontal
              className="h-4 w-4 text-slate-400"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>Last synced</span>
            <span
              className="font-mono font-medium text-white tabular-nums"
              title={project.last_synced_commit_sha ?? undefined}
            >
              {formatShortSha(project.last_synced_commit_sha)}
            </span>
          </div>
        </div>

        <div className="mt-6 space-y-5">
          <div>
            <label
              htmlFor="webhook-payload-url"
              className="block text-xs font-medium text-slate-300"
            >
              Payload URL
            </label>
            <div className="mt-2 flex items-center gap-2">
              <input
                id="webhook-payload-url"
                type="text"
                readOnly
                value={endpointUrl}
                className="h-9 min-w-0 flex-1 rounded-xl border border-white/[0.12] bg-black/35 px-3 font-mono text-xs text-slate-200 transition-[border-color] duration-[150ms] ease-signature hover:border-white/[0.22] focus:border-sky-400/50 focus:outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
              />
              <button
                type="button"
                onClick={handleCopyUrl}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white whitespace-nowrap transition-[background-color,border-color,color] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
              >
                {copiedUrl ? (
                  <>
                    <Check
                      className="h-4 w-4 text-sky-300"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy
                      className="h-4 w-4"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span>Copy URL</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3">
            <p className="text-xs font-medium text-white">Setup checklist</p>
            <ul className="mt-2 space-y-2 text-xs text-slate-300">
              <li className="flex items-start gap-2">
                <span
                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400"
                  aria-hidden="true"
                />
                <span>
                  Content type:{" "}
                  <code className="font-mono text-white">application/json</code>
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400"
                  aria-hidden="true"
                />
                <span>
                  Events: select{" "}
                  <span className="font-medium text-white">
                    Just the push event
                  </span>
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span
                  className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400"
                  aria-hidden="true"
                />
                <span>
                  Target branch:{" "}
                  <code className="font-mono text-white">
                    {project.default_branch}
                  </code>
                </span>
              </li>
            </ul>
          </div>

          {error && (
            <AlertBanner tone="error" onDismiss={() => setError(null)}>
              {error}
            </AlertBanner>
          )}

          {ephemeralSecret && (
            <div
              role="status"
              aria-label="New webhook secret"
              className="rounded-xl border border-amber-400/25 bg-amber-400/10 p-4"
            >
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-medium text-amber-200">
                    Save this webhook secret now
                  </p>
                  <p className="mt-1 text-xs leading-5 text-slate-300">
                    For security, this secret is shown only once and cannot be
                    retrieved again after you dismiss it.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDismissSecret}
                  className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg px-3 text-xs font-medium text-slate-200 transition-colors duration-[150ms] hover:bg-white/[0.08] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                >
                  Dismiss
                </button>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <code
                  data-testid="webhook-secret-value"
                  className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-amber-400/25 bg-black/40 px-3 py-2 font-mono text-xs text-white select-all"
                >
                  {ephemeralSecret}
                </code>
                <button
                  type="button"
                  onClick={handleCopySecret}
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white whitespace-nowrap transition-[background-color,border-color,color] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                >
                  {copiedSecret ? (
                    <>
                      <Check
                        className="h-4 w-4 text-sky-300"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy
                        className="h-4 w-4"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Copy secret</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="mt-6 flex flex-col gap-3 border-t border-white/[0.08] pt-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-slate-400">
          Generating a new secret immediately invalidates any previously
          configured webhook secret
        </p>
        <button
          type="button"
          disabled={isRotating}
          aria-busy={isRotating || undefined}
          onClick={handleRotateSecret}
          className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white whitespace-nowrap transition-[background-color,border-color,color,opacity] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isRotating ? (
            <Loader2
              className="h-4 w-4 animate-spin"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          ) : (
            <KeyRound
              className="h-4 w-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          )}
          <span>
            {hasRotated ? "Rotate webhook secret" : "Generate webhook secret"}
          </span>
        </button>
      </div>
    </section>
  );
}
