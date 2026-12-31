import { useState } from "react";
import { ChevronDown, ChevronRight, FileCode2, ReceiptText } from "lucide-react";
import type {
  ProjectUsageOut,
  UsageActionGroup,
  UsageActivityPageOut,
} from "../../api/types";
import { Button, Spinner } from "../../components/ui";
import { formatRelativeDate, formatShortSha } from "../../lib/rbac";

const KIND_LABELS: Record<string, string> = {
  plan: "Plan",
  document: "Doc",
  section: "Section",
  other: "Step",
};

const FILTER_SELECT_CLASS =
  "h-8 max-w-full min-w-0 rounded-xl border border-white/10 bg-white/[0.05] px-3.5 text-xs font-normal text-slate-200 transition-[background-color,border-color] duration-[150ms] ease-signature hover:border-white/20 hover:bg-white/[0.08] focus:border-blue-400/50 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2";

function actionToneClass(action: string): string {
  const lower = action.toLowerCase();
  if (lower.includes("webhook")) return "text-amber-300/90";
  if (lower.includes("section") || lower.includes("refresh"))
    return "text-purple-300/90";
  return "text-sky-300/90";
}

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
    <section className="usage-bento-card flex h-full min-w-0 flex-col overflow-hidden">
      <div className="flex flex-col gap-4 border-b border-white/[0.08] px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-medium text-white">
            Where each token went
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Select any run to inspect documents, sections, and source files
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter usage by project"
            value={selectedProjectId}
            onChange={(e) => onProjectChange(e.target.value)}
            className={FILTER_SELECT_CLASS}
          >
            <option value="" className="bg-[#0b1222] text-slate-200">
              All projects
            </option>
            {liveProjects.map((p) => (
              <option
                key={p.project_id!}
                value={p.project_id!}
                className="bg-[#0b1222] text-slate-200"
              >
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
            className={FILTER_SELECT_CLASS}
          >
            <option value="" className="bg-[#0b1222] text-slate-200">
              All runs
            </option>
            <option value="full_gen" className="bg-[#0b1222] text-slate-200">
              Full repo generation
            </option>
            <option value="section_regen" className="bg-[#0b1222] text-slate-200">
              Section refresh
            </option>
            <option value="webhook_sync" className="bg-[#0b1222] text-slate-200">
              Webhook sync
            </option>
          </select>
        </div>
      </div>

      {isLoading ? (
        <Spinner label="Loading usage receipts" />
      ) : isError ? (
        <div className="p-6 text-sm text-status-danger-fg">
          {errorMessage ?? "Could not load usage history."}
        </div>
      ) : items.length === 0 ? (
        <div className="p-6">
          <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.02] px-6 py-10 text-center">
            <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-slate-300">
              <ReceiptText
                className="h-4 w-4"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            </div>
            <h3 className="text-sm font-medium text-white">No token runs yet</h3>
            <p className="mt-1 max-w-md text-xs leading-5 text-slate-400">
              Once you generate documentation, refresh a section, or run a webhook
              sync, every run's exact cost receipt will appear here
            </p>
          </div>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-white/[0.07]">
            {items.map((run) => {
              const isOpen = Boolean(expandedIds[run.id]);
              return (
                <li key={run.id} className="bg-transparent">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleRow(run.id)}
                    className="flex w-full flex-col gap-2 px-6 py-4 text-left transition-colors duration-[150ms] ease-signature hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-[-1px] sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <span
                        className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-lg transition-colors duration-[150ms] ${
                          isOpen
                            ? "bg-blue-500/20 text-sky-300"
                            : "bg-white/[0.06] text-slate-400"
                        }`}
                        aria-hidden="true"
                      >
                        {isOpen ? (
                          <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                        )}
                      </span>
                      <div className="min-w-0">
                        <span className="text-sm font-medium text-white">
                          {run.summary}
                        </span>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                          <span className="text-slate-200">{run.project_name}</span>
                          <span className={`font-mono ${actionToneClass(run.action_label)}`}>
                            {run.action_label}
                          </span>
                          {run.is_project_deleted && (
                            <span className="font-mono text-slate-400">deleted</span>
                          )}
                          <span>{formatRelativeDate(run.created_at)}</span>
                          {run.commit_sha && (
                            <span className="font-mono tabular-nums">
                              {formatShortSha(run.commit_sha)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 pl-8 text-left font-mono tabular-nums sm:pl-0 sm:text-right">
                      <p className="text-sm font-medium text-white">
                        {run.tokens_used.toLocaleString()} tokens
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        {run.prompt_tokens.toLocaleString()} in ·{" "}
                        {run.completion_tokens.toLocaleString()} out
                      </p>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="border-t border-white/[0.07] bg-black/35 px-6 py-4 sm:pl-14">
                      {(run.items ?? []).length === 0 ? (
                        <p className="text-xs text-slate-400">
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
                        <ul className="divide-y divide-white/[0.07]">
                          {(run.items ?? []).map((item, idx) => {
                            const share =
                              run.tokens_used > 0
                                ? Math.round((item.tokens / run.tokens_used) * 100)
                                : 0;
                            const itemFiles = item.files ?? [];
                            return (
                              <li
                                key={`${run.id}-${idx}-${item.label}`}
                                className="py-3 first:pt-0 last:pb-0"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-3">
                                    <span
                                      className={`font-mono text-xs ${
                                        item.kind === "plan"
                                          ? "text-slate-400"
                                          : "text-sky-300"
                                      }`}
                                    >
                                      {KIND_LABELS[item.kind] ?? "Step"}
                                    </span>
                                    <span className="truncate text-xs font-medium text-white">
                                      {item.label}
                                    </span>
                                  </div>
                                  <span className="shrink-0 font-mono text-xs font-medium text-white tabular-nums">
                                    {item.tokens.toLocaleString()} tokens{" "}
                                    <span className="font-normal text-slate-400">
                                      ({share}%)
                                    </span>
                                  </span>
                                </div>

                                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                                  <div
                                    className="h-full rounded-full bg-sky-400"
                                    style={{ width: `${Math.max(share, 2)}%` }}
                                  />
                                </div>

                                {itemFiles.length > 0 && (
                                  <div className="mt-3 flex flex-wrap items-center gap-2">
                                    {itemFiles.map((filePath) => (
                                      <span
                                        key={filePath}
                                        className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-xs text-slate-200"
                                      >
                                        <FileCode2
                                          className="h-3.5 w-3.5 shrink-0 text-slate-400"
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
            <div className="flex items-center justify-between border-t border-white/[0.08] px-6 py-3">
              <p className="font-mono text-xs text-slate-400 tabular-nums">
                Showing {offset + 1}–{Math.min(offset + items.length, total)} of {total}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={offset === 0}
                  onClick={() => onOffsetChange(Math.max(0, offset - limit))}
                  className="rounded-xl"
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!activity?.has_more}
                  onClick={() => onOffsetChange(offset + limit)}
                  className="rounded-xl"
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
