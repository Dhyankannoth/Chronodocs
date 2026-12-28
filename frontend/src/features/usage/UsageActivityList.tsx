import { useState } from "react";
import { ChevronDown, ChevronRight, FileCode2, ReceiptText } from "lucide-react";
import type {
  ProjectUsageOut,
  UsageActionGroup,
  UsageActivityPageOut,
} from "../../api/types";
import { Badge, Button, EmptyState, Spinner } from "../../components/ui";
import { formatRelativeDate, formatShortSha } from "../../lib/rbac";

const KIND_LABELS: Record<string, string> = {
  plan: "Plan",
  document: "Doc",
  section: "Section",
  other: "Step",
};

export function UsageActivityList({
  activity,
  isLoading,
  isError,
  errorMessage,
  projects,
  selectedProjectId,
  selectedAction,
  offset,
  limit,
  onProjectChange,
  onActionChange,
  onOffsetChange,
}: {
  activity: UsageActivityPageOut | undefined;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  projects: ProjectUsageOut[];
  selectedProjectId: string;
  selectedAction: UsageActionGroup | "";
  offset: number;
  limit: number;
  onProjectChange: (projectId: string) => void;
  onActionChange: (action: UsageActionGroup | "") => void;
  onOffsetChange: (nextOffset: number) => void;
}) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  function toggleRow(id: string) {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  const liveProjects = projects.filter((p) => p.project_id !== null);
  const items = activity?.items ?? [];
  const total = activity?.total ?? 0;

  return (
    <section className="rounded-xl border border-stone-200 bg-white">
      <div className="flex flex-col gap-3 border-b border-stone-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">
            Where each token went
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Click any run to inspect the exact documents, sections, and source files it used.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter usage by project"
            value={selectedProjectId}
            onChange={(e) => onProjectChange(e.target.value)}
            className="h-8 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-zinc-700 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
          >
            <option value="">All projects</option>
            {liveProjects.map((p) => (
              <option key={p.project_id!} value={p.project_id!}>
                {p.project_name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter usage by action"
            value={selectedAction}
            onChange={(e) =>
              onActionChange(e.target.value as UsageActionGroup | "")
            }
            className="h-8 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-zinc-700 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
          >
            <option value="">All runs</option>
            <option value="full_gen">Full repo generation</option>
            <option value="section_regen">Section refresh</option>
            <option value="webhook_sync">Webhook sync</option>
          </select>
        </div>
      </div>

      {isLoading ? (
        <Spinner label="Loading usage receipts" />
      ) : isError ? (
        <div className="p-5 text-sm text-red-800">{errorMessage ?? "Could not load usage history."}</div>
      ) : items.length === 0 ? (
        <div className="p-5">
          <EmptyState
            icon={<ReceiptText className="h-7 w-7" strokeWidth={1.5} />}
            title="No token runs yet"
            description="Once you generate documentation, refresh a section, or run a webhook sync, every run's exact cost receipt will appear here."
          />
        </div>
      ) : (
        <>
          <ul className="divide-y divide-stone-100">
            {items.map((run) => {
              const isOpen = Boolean(expandedIds[run.id]);
              return (
                <li key={run.id} className="bg-white">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleRow(run.id)}
                    className="flex w-full items-start justify-between gap-4 px-5 py-3.5 text-left transition-colors hover:bg-stone-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-700"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      {isOpen ? (
                        <ChevronDown
                          className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      ) : (
                        <ChevronRight
                          className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-zinc-900">
                            {run.summary}
                          </span>
                          <Badge tone="neutral">{run.action_label}</Badge>
                          {run.is_project_deleted && (
                            <Badge tone="neutral">Deleted</Badge>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-500">
                          <span className="font-medium text-zinc-700">
                            {run.project_name}
                          </span>
                          <span>{formatRelativeDate(run.created_at)}</span>
                          {run.commit_sha && (
                            <span className="font-mono">
                              {formatShortSha(run.commit_sha)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold text-zinc-900 tabular-nums">
                        {run.tokens_used.toLocaleString()} tokens
                      </p>
                      <p className="mt-0.5 text-xs text-zinc-500 tabular-nums">
                        {run.prompt_tokens.toLocaleString()} in · {run.completion_tokens.toLocaleString()} out
                      </p>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="border-t border-stone-100 bg-stone-50/60 px-5 py-3.5 pl-11">
                      {(run.items ?? []).length === 0 ? (
                        <p className="text-xs text-zinc-500">
                          Detailed per-file breakdown was not recorded for this run
                          {run.model_name ? (
                            <>
                              {" "}
                              (<span className="font-mono">{run.model_name}</span>)
                            </>
                          ) : null}
                          .
                        </p>
                      ) : (
                        <ul className="space-y-2.5">
                          {(run.items ?? []).map((item, idx) => {
                            const share =
                              run.tokens_used > 0
                                ? Math.round((item.tokens / run.tokens_used) * 100)
                                : 0;
                            const itemFiles = item.files ?? [];
                            return (
                              <li
                                key={`${run.id}-${idx}-${item.label}`}
                                className="rounded-lg border border-stone-200 bg-white px-3.5 py-2.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <Badge tone={item.kind === "plan" ? "neutral" : "teal"}>
                                      {KIND_LABELS[item.kind] ?? "Step"}
                                    </Badge>
                                    <span className="truncate text-xs font-medium text-zinc-900">
                                      {item.label}
                                    </span>
                                  </div>
                                  <span className="shrink-0 text-xs font-medium text-zinc-900 tabular-nums">
                                    {item.tokens.toLocaleString()} tokens{" "}
                                    <span className="font-normal text-zinc-500">
                                      ({share}%)
                                    </span>
                                  </span>
                                </div>

                                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                                  <div
                                    className="h-full rounded-full bg-teal-700"
                                    style={{ width: `${Math.max(share, 2)}%` }}
                                  />
                                </div>

                                {itemFiles.length > 0 && (
                                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                    {itemFiles.map((filePath) => (
                                      <span
                                        key={filePath}
                                        className="inline-flex max-w-full items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700"
                                      >
                                        <FileCode2
                                          className="h-3 w-3 shrink-0 text-zinc-400"
                                          strokeWidth={1.5}
                                          aria-hidden="true"
                                        />
                                        <span className="truncate">{filePath}</span>
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {total > limit && (
            <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3">
              <p className="text-xs text-zinc-500 tabular-nums">
                Showing {offset + 1}–{Math.min(offset + items.length, total)} of {total}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={offset === 0}
                  onClick={() => onOffsetChange(Math.max(0, offset - limit))}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!activity?.has_more}
                  onClick={() => onOffsetChange(offset + limit)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
