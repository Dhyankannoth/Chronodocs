import { useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { AlertBanner, Button, Spinner } from "../../components/ui";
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

const STATUS_DOT: Record<PendingUpdateStatus, string> = {
  pending: "bg-sky-400",
  approved: "bg-emerald-400",
  rejected: "bg-rose-400",
  superseded: "bg-slate-500",
};

const STATUS_TEXT: Record<PendingUpdateStatus, string> = {
  pending: "text-sky-300",
  approved: "text-emerald-300",
  rejected: "text-rose-300",
  superseded: "text-slate-400",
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
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      <div className="border-b border-hairline pb-8">
        <h1 className="text-[36px] leading-[1.1] font-medium tracking-[-0.04em] text-ink-display">
          Pending updates
        </h1>
        <p className="mt-2 text-sm text-slate-300">
          Review proposed documentation changes from commits and section
          regenerations before applying them
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="Filter updates by status"
          className="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-[10px] border border-white/[0.09] bg-[rgba(7,12,24,0.58)] p-1 backdrop-blur-xl"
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
                className={`h-8 rounded-[6px] px-3 text-xs font-medium whitespace-nowrap transition-[background-color,color] duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 ${
                  active
                    ? "bg-white/[0.11] text-white"
                    : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {!updatesQuery.isLoading && !updatesQuery.isError && (
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {updates.length} {updates.length === 1 ? "update" : "updates"}
          </span>
        )}
      </div>

      {notice && (
        <AlertBanner
          tone="success"
          onDismiss={() => setNotice(null)}
          className="mt-6"
        >
          {notice}
        </AlertBanner>
      )}

      <div className="mt-6">
        {updatesQuery.isLoading ? (
          <div className="usage-bento-card p-8">
            <Spinner label="Loading updates" />
          </div>
        ) : updatesQuery.isError ? (
          <AlertBanner tone="error" title="Could not load updates">
            {updatesQuery.error.message}
          </AlertBanner>
        ) : updates.length === 0 ? (
          <div className="usage-bento-card grid grid-cols-1 divide-y divide-white/[0.08] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <div className="flex flex-col justify-between gap-6 p-6 sm:p-8 lg:col-span-8">
              <div>
                <div className="inline-flex items-center gap-2 font-mono text-xs text-slate-400">
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-slate-500"
                    aria-hidden="true"
                  />
                  <span>
                    {status === "all" ? "All statuses" : STATUS_LABEL[status]}
                  </span>
                </div>
                <h2 className="mt-4 text-lg font-medium tracking-[-0.02em] text-white">
                  {status === "pending"
                    ? "No pending updates"
                    : status === "all"
                      ? "No updates yet"
                      : `No ${status} updates`}
                </h2>
                <p className="mt-2 max-w-lg text-sm leading-6 text-slate-400">
                  {status === "pending"
                    ? "When repository pushes or section regenerations propose edits, they will appear here for review"
                    : "Switch status tabs above to inspect other update history"}
                </p>
              </div>
            </div>

            <div className="p-6 sm:p-8 lg:col-span-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-slate-300">
                  Review queue
                </span>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  0 updates
                </span>
              </div>
              <dl className="mt-4 space-y-3 border-t border-white/[0.08] pt-4 text-xs tabular-nums">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Active filter</dt>
                  <dd className="font-mono text-slate-200">
                    {status === "all" ? "All" : STATUS_LABEL[status]}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Sources</dt>
                  <dd className="font-mono text-slate-400">
                    Commits, regenerations
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Approval</dt>
                  <dd className="font-mono text-slate-400">
                    {editable ? "Required before publish" : "Read-only access"}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {updates.map((update) => {
              const versionMismatch =
                update.base_version !== update.current_version;
              const statusText = STATUS_TEXT[update.status];
              const statusDot = STATUS_DOT[update.status];
              const cardError = cardErrors[update.id];
              const isBusy = activeAction?.id === update.id;
              const isApproving = isBusy && activeAction?.kind === "approve";
              const isForcing = isBusy && activeAction?.kind === "force";
              const isRejecting = isBusy && activeAction?.kind === "reject";

              return (
                <article
                  key={update.id}
                  className="usage-bento-card min-w-0 overflow-hidden"
                >
                  <div className="flex flex-col gap-4 border-b border-white/[0.08] px-6 py-5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-2">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <Link
                          to={`/projects/${project.id}/docs/${update.document_id}#section-${update.section_id}`}
                          className="min-w-0 truncate rounded-ui-sm text-base font-medium text-white underline-offset-4 transition-colors duration-[150ms] hover:text-sky-300 hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                        >
                          {update.section_heading}
                        </Link>
                        <span
                          className="hidden h-3 w-px bg-white/10 sm:inline-block"
                          aria-hidden="true"
                        />
                        <span
                          className={`inline-flex shrink-0 items-center gap-1.5 font-mono text-xs ${statusText}`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${statusDot}`}
                            aria-hidden="true"
                          />
                          <span>{STATUS_LABEL[update.status]}</span>
                        </span>
                        {versionMismatch && (
                          <span className="inline-flex items-center gap-1.5 rounded-[6px] border border-amber-400/20 bg-amber-400/[0.07] px-2 py-0.5 font-mono text-xs text-amber-300 tabular-nums">
                            <span
                              className="h-1.5 w-1.5 rounded-full bg-amber-400"
                              aria-hidden="true"
                            />
                            <span>
                              Base v{update.base_version} vs current v
                              {update.current_version}
                            </span>
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-400 tabular-nums">
                        <span className="inline-flex items-center gap-1.5 font-medium text-slate-300 whitespace-nowrap">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              update.sync_mode === "auto"
                                ? "bg-sky-400"
                                : "bg-slate-500"
                            }`}
                            aria-hidden="true"
                          />
                          {update.sync_mode === "auto"
                            ? "Auto-synced"
                            : "Manual"}
                        </span>
                        <span
                          className="font-mono text-slate-300"
                          title={update.commit_sha}
                        >
                          {formatShortSha(update.commit_sha)}
                        </span>
                        <span className="font-mono">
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
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-busy={isApproving || undefined}
                          onClick={() =>
                            approveMutation.mutate({ update, force: false })
                          }
                          className="inline-flex h-8 items-center justify-center rounded-[8px] bg-white px-3.5 text-xs font-medium text-slate-950 whitespace-nowrap transition-[background-color,transform,opacity] duration-[150ms] ease-signature hover:bg-slate-200 active:scale-[0.98] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-busy={isRejecting || undefined}
                          onClick={() => rejectMutation.mutate(update)}
                          className="inline-flex h-8 items-center justify-center rounded-[8px] border border-white/15 bg-white/[0.04] px-3.5 text-xs font-medium text-slate-200 whitespace-nowrap transition-[background-color,border-color,color,transform,opacity] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.09] hover:text-white active:scale-[0.98] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-4 p-6">
                    {cardError && (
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
                            <div className="mt-3 overflow-hidden rounded-[8px] border border-status-warning-border bg-black/40">
                              <div className="border-b border-status-warning-border bg-status-warning-bg px-3 py-2 font-mono text-xs font-medium text-status-warning-fg tabular-nums">
                                Current section content (v
                                {cardError.conflict.current_version})
                              </div>
                              <pre className="overflow-x-auto px-3 py-2 font-mono text-xs leading-5 text-slate-200 whitespace-pre">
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
                            <span className="text-xs text-slate-300">
                              Overwrites the current section version with this
                              proposal
                            </span>
                          </div>
                        )}
                      </AlertBanner>
                    )}

                    <DiffViewer
                      oldText={update.current_content}
                      newText={update.proposed_content}
                    />

                    {update.reviewed_at && (
                      <p className="border-t border-white/[0.08] pt-3 text-xs text-slate-400 tabular-nums">
                        Reviewed{" "}
                        <time
                          dateTime={update.reviewed_at}
                          title={formatDateTime(update.reviewed_at)}
                          className="text-slate-300"
                        >
                          {formatDateTime(update.reviewed_at)}
                        </time>
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
