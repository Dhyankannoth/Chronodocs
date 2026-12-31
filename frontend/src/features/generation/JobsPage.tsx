import { useEffect, useRef } from "react";
import { useOutletContext } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listJobs } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { GenerationJobOut, ProjectOut } from "../../api/types";
import { AlertBanner, Spinner } from "../../components/ui";
import { canEdit, formatDateTime } from "../../lib/rbac";
import { GenerateDocsButton } from "./GenerateDocsButton";

const ACTIVE_STATUSES = new Set(["queued", "running"]);

function isActiveJob(job: GenerationJobOut): boolean {
  return ACTIVE_STATUSES.has(job.status);
}

function formatJobType(jobType: string): string {
  switch (jobType) {
    case "full_gen":
      return "Full generation";
    case "incremental_sync":
      return "Incremental sync";
    case "section_regen":
      return "Section regeneration";
    default: {
      const cleaned = jobType.replace(/_/g, " ");
      return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
  }
}

function getStatusStyle(status: string): {
  dotClass: string;
  textClass: string;
  barClass: string;
} {
  switch (status) {
    case "running":
      return {
        dotClass: "bg-sky-400",
        textClass: "text-sky-300",
        barClass: "bg-sky-400",
      };
    case "completed":
      return {
        dotClass: "bg-emerald-400",
        textClass: "text-emerald-300",
        barClass: "bg-emerald-400",
      };
    case "failed":
      return {
        dotClass: "bg-rose-400",
        textClass: "text-rose-300",
        barClass: "bg-rose-400",
      };
    default:
      return {
        dotClass: "bg-slate-400",
        textClass: "text-slate-400",
        barClass: "bg-slate-400",
      };
  }
}

function formatStatusLabel(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function JobsPage() {
  const { project } = useOutletContext<{ project: ProjectOut }>();
  const queryClient = useQueryClient();
  const prevStatusesRef = useRef<Map<string, string>>(new Map());

  const jobsQuery = useQuery({
    queryKey: queryKeys.jobs(project.id),
    queryFn: () => listJobs(project.id),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data && data.some(isActiveJob)) {
        return 1500;
      }
      return false;
    },
  });

  useEffect(() => {
    const jobs = jobsQuery.data;
    if (!jobs) return;

    const prev = prevStatusesRef.current;
    let transitionedToTerminal = false;

    for (const job of jobs) {
      const previousStatus = prev.get(job.id);
      if (
        previousStatus &&
        ACTIVE_STATUSES.has(previousStatus) &&
        !ACTIVE_STATUSES.has(job.status)
      ) {
        transitionedToTerminal = true;
      }
      prev.set(job.id, job.status);
    }

    if (transitionedToTerminal) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.documents(project.id),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.me });
      void queryClient.invalidateQueries({ queryKey: queryKeys.usageAll });
    }
  }, [jobsQuery.data, project.id, queryClient]);

  const showGenerateButton =
    canEdit(project.role) && Boolean(project.github_repo_url);
  const jobs = jobsQuery.data ?? [];
  const activeCount = jobs.filter(isActiveJob).length;
  const succeededCount = jobs.filter((j) => j.status === "completed").length;
  const errorCount = jobs.filter((j) => j.status === "failed").length;
  const totalReserved = jobs.reduce((sum, j) => sum + j.reserved_tokens, 0);

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-4 border-b border-hairline pb-8 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[36px] leading-[1.1] font-medium tracking-[-0.04em] text-ink-display">
            Jobs
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Track background documentation generation and sync runs for this
            project
          </p>
        </div>
        {showGenerateButton && <GenerateDocsButton project={project} />}
      </div>

      <div className="mt-8">
        {jobsQuery.isLoading ? (
          <div className="usage-bento-card p-8">
            <Spinner label="Loading jobs" />
          </div>
        ) : jobsQuery.isError ? (
          <AlertBanner tone="error" title="Could not load jobs">
            {jobsQuery.error.message}
          </AlertBanner>
        ) : jobs.length === 0 ? (
          <div className="usage-bento-card grid grid-cols-1 divide-y divide-white/[0.08] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <div className="flex flex-col justify-between gap-6 p-6 sm:p-8 lg:col-span-8">
              <div>
                <div className="inline-flex items-center gap-2 font-mono text-xs text-slate-400">
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-slate-500"
                    aria-hidden="true"
                  />
                  <span>Idle</span>
                </div>
                <h2 className="mt-4 text-lg font-medium tracking-[-0.02em] text-white">
                  No generation jobs yet
                </h2>
                <p className="mt-2 max-w-lg text-sm leading-6 text-slate-400">
                  {project.github_repo_url
                    ? "Run full documentation generation to index your repository and draft initial sections"
                    : "Connect a GitHub repository in project settings to generate documentation automatically"}
                </p>
              </div>
              <p className="text-xs text-slate-500">
                {showGenerateButton
                  ? "Use Generate docs above to start the first run"
                  : project.github_repo_url
                    ? "Runs appear here when editors trigger generation or push commits"
                    : "Repository connection is managed in project settings"}
              </p>
            </div>

            <div className="p-6 sm:p-8 lg:col-span-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-slate-300">
                  Queue summary
                </span>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  0 runs
                </span>
              </div>
              <dl className="mt-4 space-y-3 border-t border-white/[0.08] pt-4 text-xs tabular-nums">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Status</dt>
                  <dd className="font-mono text-slate-300">Idle</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Target branch</dt>
                  <dd className="font-mono text-slate-200">
                    {project.github_repo_url
                      ? project.default_branch
                      : "Not connected"}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-400">Triggers</dt>
                  <dd className="font-mono text-slate-400">
                    Full run, sync, refresh
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-8">
              <section className="usage-bento-card min-w-0 p-6">
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
                  <h2 className="text-sm font-medium text-white">
                    Run history
                  </h2>
                  <span className="shrink-0 font-mono text-xs text-slate-400 tabular-nums">
                    {jobs.length} {jobs.length === 1 ? "run" : "runs"}
                  </span>
                </div>

                <div className="divide-y divide-white/[0.08]">
                  {jobs.map((job) => {
                    const clampedPct = Math.max(
                      0,
                      Math.min(100, job.progress_pct),
                    );
                    const style = getStatusStyle(job.status);

                    return (
                      <div key={job.id} className="py-5 first:pt-5 last:pb-0">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="text-sm font-medium text-white">
                              {formatJobType(job.job_type)}
                            </span>
                            <span
                              className="hidden h-3 w-px bg-white/10 sm:inline-block"
                              aria-hidden="true"
                            />
                            <span
                              className={`inline-flex items-center gap-1.5 font-mono text-xs ${style.textClass}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${style.dotClass}`}
                                aria-hidden="true"
                              />
                              <span>{formatStatusLabel(job.status)}</span>
                            </span>
                          </div>

                          <span className="font-mono text-xs text-slate-400 tabular-nums">
                            {job.reserved_tokens.toLocaleString()} tokens
                            reserved
                          </span>
                        </div>

                        <div className="mt-4 flex items-center gap-4">
                          <div
                            role="progressbar"
                            aria-valuenow={clampedPct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`${formatJobType(job.job_type)} progress`}
                            className="h-1 min-w-0 flex-1 overflow-hidden rounded-[2px] bg-white/[0.08]"
                          >
                            <div
                              className={`h-full rounded-[2px] transition-[width] duration-300 ease-signature ${style.barClass}`}
                              style={{ width: `${clampedPct}%` }}
                            />
                          </div>
                          <span className="w-10 shrink-0 text-right font-mono text-xs font-medium text-slate-200 tabular-nums">
                            {clampedPct}%
                          </span>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-400 tabular-nums">
                          <span>
                            Started{" "}
                            <time
                              dateTime={job.created_at}
                              className="font-mono text-slate-300"
                            >
                              {formatDateTime(job.created_at)}
                            </time>
                          </span>
                          {job.finished_at && (
                            <span>
                              Finished{" "}
                              <time
                                dateTime={job.finished_at}
                                className="font-mono text-slate-300"
                              >
                                {formatDateTime(job.finished_at)}
                              </time>
                            </span>
                          )}
                        </div>

                        {job.status === "failed" && job.error_message && (
                          <AlertBanner tone="error" className="mt-4 text-xs">
                            {job.error_message}
                          </AlertBanner>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>

            <div className="min-w-0 lg:col-span-4">
              <aside className="usage-bento-card flex h-fit min-w-0 flex-col justify-between p-6">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-medium text-white">
                    Run overview
                  </h2>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1.5 font-mono text-xs ${
                      activeCount > 0 ? "text-sky-300" : "text-slate-400"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        activeCount > 0 ? "bg-sky-400" : "bg-slate-500"
                      }`}
                      aria-hidden="true"
                    />
                    <span>{activeCount > 0 ? "In progress" : "Idle"}</span>
                  </span>
                </div>

                <dl className="mt-4 space-y-3 border-t border-white/[0.08] pt-4 text-xs tabular-nums">
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">Total runs</dt>
                    <dd className="font-mono text-slate-200">{jobs.length}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">Active</dt>
                    <dd className="font-mono text-slate-200">{activeCount}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">Succeeded</dt>
                    <dd className="font-mono text-slate-200">
                      {succeededCount}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">Errors</dt>
                    <dd className="font-mono text-slate-200">{errorCount}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-slate-400">Tokens reserved</dt>
                    <dd className="font-mono text-slate-200">
                      {totalReserved.toLocaleString()}
                    </dd>
                  </div>
                </dl>

                {project.github_repo_url && (
                  <div className="mt-4 flex items-center justify-between gap-3 border-t border-white/[0.08] pt-4 text-xs">
                    <span className="text-slate-400">Target branch</span>
                    <span className="font-mono text-slate-200">
                      {project.default_branch}
                    </span>
                  </div>
                )}
              </aside>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
