import { useEffect, useState } from "react";
import { Check, Copy, GitCommitHorizontal, KeyRound, Webhook } from "lucide-react";
import { ApiError, getWebhookEndpointUrl, rotateWebhookSecret } from "../../api/client";
import type { ProjectOut } from "../../api/types";
import { formatShortSha } from "../../lib/rbac";
import { AlertBanner, Button, DS_CARD, DS_CARD_INSET, DS_INPUT } from "../../components/ui";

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
    <section className={DS_CARD}>
      <div className="flex flex-col gap-3 border-b border-hairline-subtle px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Webhook className="h-4 w-4 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
            <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
              GitHub webhook
            </h2>
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            Receive push events to keep documentation synchronized with your repository.
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-ui-sm border border-hairline bg-layer-1 px-2.5 py-1 text-xs text-ink-secondary">
          <GitCommitHorizontal
            className="h-3.5 w-3.5 text-ink-muted"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>Last synced</span>
          <span
            className="font-mono font-medium text-ink-display tabular-nums"
            title={project.last_synced_commit_sha ?? undefined}
          >
            {formatShortSha(project.last_synced_commit_sha)}
          </span>
        </div>
      </div>

      <div className="space-y-5 px-5 py-5">
        <div>
          <label
            htmlFor="webhook-payload-url"
            className="block text-xs font-medium text-ink-secondary"
          >
            Payload URL
          </label>
          <div className="mt-1.5 flex items-center gap-2">
            <input
              id="webhook-payload-url"
              type="text"
              readOnly
              value={endpointUrl}
              className={`min-w-0 flex-1 ${DS_INPUT} font-mono text-xs`}
            />
            <Button
              variant="secondary"
              size="sm"
              className="h-9 shrink-0"
              onClick={handleCopyUrl}
            >
              {copiedUrl ? (
                <>
                  <Check className="h-4 w-4 text-accent-teal-solid" strokeWidth={1.5} aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  <span>Copy URL</span>
                </>
              )}
            </Button>
          </div>
        </div>

        <div className={`${DS_CARD_INSET} px-4 py-3`}>
          <p className="text-xs font-medium text-ink-display">Setup checklist</p>
          <ul className="mt-2 space-y-1.5 text-xs text-ink-secondary">
            <li className="flex items-start gap-2">
              <span
                className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent-teal-solid"
                aria-hidden="true"
              />
              <span>
                Content type:{" "}
                <code className="font-mono text-ink-display">application/json</code>
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span
                className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent-teal-solid"
                aria-hidden="true"
              />
              <span>
                Events: select{" "}
                <span className="font-medium text-ink-display">Just the push event</span>
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span
                className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent-teal-solid"
                aria-hidden="true"
              />
              <span>
                Target branch:{" "}
                <code className="font-mono text-ink-display">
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
            className="rounded-ui-md border border-status-warning-border bg-status-warning-bg p-4"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="text-[13px] font-medium text-status-warning-fg">
                  Save this webhook secret now
                </p>
                <p className="mt-0.5 text-xs text-ink-body">
                  For security, this secret is shown only once and cannot be retrieved again after you dismiss it.
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={handleDismissSecret}>
                Dismiss
              </Button>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <code
                data-testid="webhook-secret-value"
                className="min-w-0 flex-1 overflow-x-auto rounded-ui-sm border border-status-warning-border bg-layer-1 px-3 py-2 font-mono text-xs text-ink-display select-all"
              >
                {ephemeralSecret}
              </code>
              <Button
                variant="secondary"
                size="sm"
                className="h-9 shrink-0"
                onClick={handleCopySecret}
              >
                {copiedSecret ? (
                  <>
                    <Check className="h-4 w-4 text-accent-teal-solid" strokeWidth={1.5} aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                    <span>Copy secret</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-3 border-t border-hairline-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-ink-muted">
            Generating a new secret immediately invalidates any previously configured webhook secret.
          </p>
          <Button
            variant="secondary"
            size="sm"
            loading={isRotating}
            onClick={handleRotateSecret}
          >
            <KeyRound className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>
              {hasRotated ? "Rotate webhook secret" : "Generate webhook secret"}
            </span>
          </Button>
        </div>
      </div>
    </section>
  );
}
