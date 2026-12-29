import { useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  GitCommitHorizontal,
  GitPullRequestDraft,
  X,
} from "lucide-react";
import {
  ApiError,
  approvePendingUpdate,
  listPendingUpdates,
  rejectPendingUpdate,
} from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type {
  ConflictDetail,
  PendingUpdateOut,
  PendingUpdateStatus,
  ProjectOut,
} from "../../api/types";
import {
  AlertBanner,
  Badge,
  Button,
  DS_CARD,
  EmptyState,
  Spinner,
  SyncModeDot,
} from "../../components/ui";
import {
  canEdit,
  formatDateTime,
  formatRelativeDate,
  formatShortSha,
} from "../../lib/rbac";
import { DiffViewer } from "./DiffViewer";

type FilterStatus = PendingUpdateStatus | "all";

const STATUS_TABS: { value: FilterStatus; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "superseded", label: "Superseded" },
  { value: "all", label: "All" },
];

const STATUS_TONE: Record<
  PendingUpdateStatus,
  "teal" | "green" | "red" | "neutral"
> = {
  pending: "teal",
  approved: "green",
  rejected: "red",
  superseded: "neutral",
};

const STATUS_LABEL: Record<PendingUpdateStatus, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  superseded: "Superseded",
};

interface CardErrorState {
  message: string;
  isConflict: boolean;
  conflict: ConflictDetail | null;
}

export function PendingUpdatesPage() {
  const { project } = useOutletContext<{ project: ProjectOut }>();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<FilterStatus>("pending");
  const [notice, setNotice] = useState<string | null>(null);
  const [cardErrors, setCardErrors] = useState<Record<string, CardErrorState>>(
    {},
  );
  const [activeAction, setActiveAction] = useState<{
    id: string;
    kind: "approve" | "force" | "reject";
  } | null>(null);

  const editable = canEdit(project.role);

  const updatesQuery = useQuery({
    queryKey: queryKeys.pendingUpdates(project.id, status),
    queryFn: () => listPendingUpdates(project.id, status),
  });

  function clearCardError(updateId: string) {
    setCardErrors((prev) => {
      if (!(updateId in prev)) return prev;
      const next = { ...prev };
      delete next[updateId];
      return next;
    });
  }

  async function invalidateAfterReview(update: PendingUpdateOut) {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: queryKeys.pendingUpdatesAll(project.id),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.document(project.id, update.document_id),
      }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.documents(project.id),
      }),
    ]);
  }

  const approveMutation = useMutation({
    mutationFn: ({
      update,
      force,
    }: {
      update: PendingUpdateOut;
      force: boolean;
    }) => approvePendingUpdate(project.id, update.id, force),
    onMutate: ({ update, force }) => {
      setNotice(null);
      clearCardError(update.id);
      setActiveAction({ id: update.id, kind: force ? "force" : "approve" });
    },
    onSuccess: async (_data, { update, force }) => {
      setNotice(
        force
          ? `Force-approved update for "${update.section_heading}".`
          : `Approved update for "${update.section_heading}".`,
      );
      await invalidateAfterReview(update);
    },
    onError: (err, { update }) => {
      if (err instanceof ApiError && err.status === 409) {
        setCardErrors((prev) => ({
          ...prev,
          [update.id]: {
            message: err.message,
            isConflict: true,
            conflict: err.conflict,
          },
        }));
        return;
      }
      setCardErrors((prev) => ({
        ...prev,
        [update.id]: {
          message:
            err instanceof Error ? err.message : "Could not approve update.",
          isConflict: false,
          conflict: null,
        },
      }));
    },
    onSettled: () => {
      setActiveAction(null);
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (update: PendingUpdateOut) =>
      rejectPendingUpdate(project.id, update.id),
    onMutate: (update) => {
      setNotice(null);
      clearCardError(update.id);
      setActiveAction({ id: update.id, kind: "reject" });
    },
    onSuccess: async (_data, update) => {
      setNotice(`Rejected update for "${update.section_heading}".`);
      await invalidateAfterReview(update);
    },
    onError: (err, update) => {
      setCardErrors((prev) => ({
        ...prev,
        [update.id]: {
          message:
            err instanceof Error ? err.message : "Could not reject update.",
          isConflict: false,
          conflict: null,
        },
      }));
    },
    onSettled: () => {
      setActiveAction(null);
    },
  });

  const updates = updatesQuery.data ?? [];

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 md:px-10">
      <div className="flex flex-col gap-1">
        <p className="text-[11px] font-normal uppercase tracking-[0.22em] text-ink-muted">
          Review Queue
        </p>
        <h1 className="mt-1 text-[32px] leading-[1.1] font-medium tracking-[-0.045em] text-ink-display">
          Pending updates
        </h1>
        <p className="text-[13px] text-ink-secondary">
          Review proposed documentation changes from commits and section
          regenerations before applying them.
        </p>
      </div>

      <div
        role="tablist"
        aria-label="Filter updates by status"
        className="mt-6 flex gap-1 overflow-x-auto border-b border-hairline"
      >
        {STATUS_TABS.map((tab) => {
          const active = status === tab.value;
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setStatus(tab.value);
                setNotice(null);
              }}
              className={`-mb-px border-b-2 px-3 py-2 text-[13px] whitespace-nowrap transition-[border-color,color] duration-[140ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-[-2px] ${
                active
                  ? "border-accent-teal-solid font-medium text-ink-display"
                  : "border-transparent text-ink-secondary hover:border-hairline-strong hover:text-ink-display"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {notice && (
        <AlertBanner
          tone="success"
          onDismiss={() => setNotice(null)}
          className="mt-4"
        >
          {notice}
        </AlertBanner>
      )}

      <div className="mt-5">
        {updatesQuery.isLoading ? (
          <Spinner label="Loading updates" />
        ) : updatesQuery.isError ? (
          <AlertBanner tone="error" title="Could not load updates">
            {updatesQuery.error.message}
          </AlertBanner>
        ) : updates.length === 0 ? (
          <EmptyState
            icon={<GitPullRequestDraft className="h-8 w-8" strokeWidth={1.5} />}
            title={
              status === "pending"
                ? "No pending updates"
                : status === "all"
                  ? "No updates yet"
                  : `No ${status} updates`
            }
            description={
              status === "pending"
                ? "When repository pushes or section regenerations propose edits, they will appear here for review."
                : "Try switching status tabs to inspect other update history."
            }
          />
        ) : (
          <div className="space-y-4">
            {updates.map((update) => {
              const versionMismatch =
                update.base_version !== update.current_version;
              const cardError = cardErrors[update.id];
              const isBusy = activeAction?.id === update.id;
              const isApproving = isBusy && activeAction?.kind === "approve";
              const isForcing = isBusy && activeAction?.kind === "force";
              const isRejecting = isBusy && activeAction?.kind === "reject";

              return (
                <article
                  key={update.id}
                  className={`min-w-0 ${DS_CARD} p-4 sm:p-5`}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/projects/${project.id}/docs/${update.document_id}#section-${update.section_id}`}
                          className="inline-flex min-w-0 items-center gap-1 rounded-ui-sm text-[15px] font-medium tracking-[-0.02em] text-ink-display transition-colors hover:text-ink-link focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                        >
                          <span className="truncate">
                            {update.section_heading}
                          </span>
                          <ArrowUpRight
                            className="h-3.5 w-3.5 shrink-0 text-ink-muted"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        </Link>
                        <Badge tone={STATUS_TONE[update.status]}>
                          {STATUS_LABEL[update.status]}
                        </Badge>
                        {versionMismatch && (
                          <Badge tone="amber">
                            <AlertTriangle
                              className="h-3 w-3"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                            <span className="font-mono tabular-nums">
                              Base v{update.base_version} vs current v
                              {update.current_version}
                            </span>
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                        <SyncModeDot mode={update.sync_mode} />
                        <span
                          className="inline-flex items-center gap-1 font-mono text-ink-secondary tabular-nums"
                          title={update.commit_sha}
                        >
                          <GitCommitHorizontal
                            className="h-3.5 w-3.5 text-ink-muted"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          {formatShortSha(update.commit_sha)}
                        </span>
                        <span className="font-mono tabular-nums">
                          Base v{update.base_version} · Current v
                          {update.current_version}
                        </span>
                        <time
                          dateTime={update.created_at}
                          title={formatDateTime(update.created_at)}
                        >
                          {formatRelativeDate(update.created_at)}
                        </time>
                      </div>
                    </div>

                    {editable && update.status === "pending" && (
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          variant="teal"
                          size="sm"
                          loading={isApproving}
                          disabled={isBusy}
                          onClick={() =>
                            approveMutation.mutate({ update, force: false })
                          }
                        >
                          <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                          Approve
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={isRejecting}
                          disabled={isBusy}
                          onClick={() => rejectMutation.mutate(update)}
                        >
                          <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>

                  {cardError && (
                    <div className="mt-4">
                      <AlertBanner
                        tone={cardError.isConflict ? "warning" : "error"}
                        title={
                          cardError.isConflict
                            ? "Version conflict detected"
                            : "Action failed"
                        }
                        onDismiss={() => clearCardError(update.id)}
                      >
                        <p>{cardError.message}</p>
                        {cardError.isConflict &&
                          cardError.conflict?.current_content && (
                            <div className="mt-2.5 overflow-hidden rounded-ui-sm border border-status-warning-border bg-layer-1">
                              <div className="border-b border-status-warning-border bg-status-warning-bg px-2.5 py-1 font-mono text-xs font-medium text-status-warning-fg tabular-nums">
                                Current section content (v
                                {cardError.conflict.current_version})
                              </div>
                              <pre className="overflow-x-auto px-2.5 py-2 font-mono text-xs leading-5 text-ink-body whitespace-pre">
                                {cardError.conflict.current_content}
                              </pre>
                            </div>
                          )}
                        {cardError.isConflict && editable && (
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <Button
                              variant="danger"
                              size="sm"
                              loading={isForcing}
                              disabled={isBusy}
                              onClick={() =>
                                approveMutation.mutate({
                                  update,
                                  force: true,
                                })
                              }
                            >
                              Force approve
                            </Button>
                            <span className="text-xs text-ink-body">
                              Overwrites the current section version with this
                              proposal.
                            </span>
                          </div>
                        )}
                      </AlertBanner>
                    </div>
                  )}

                  <div className="mt-4">
                    <DiffViewer
                      oldText={update.current_content}
                      newText={update.proposed_content}
                    />
                  </div>

                  {update.reviewed_at && (
                    <p className="mt-3 text-xs text-ink-muted">
                      Reviewed{" "}
                      <time
                        dateTime={update.reviewed_at}
                        title={formatDateTime(update.reviewed_at)}
                      >
                        {formatDateTime(update.reviewed_at)}
                      </time>
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
