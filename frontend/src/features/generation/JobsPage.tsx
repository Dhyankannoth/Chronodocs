import { useEffect, useRef } from "react";
import { useOutletContext } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Coins, Loader2 } from "lucide-react";
import { listJobs } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { GenerationJobOut, ProjectOut } from "../../api/types";
import {
  AlertBanner,
  Badge,
  DS_CARD,
  EmptyState,
  Spinner,
} from "../../components/ui";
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

function getStatusBadgeTone(
  status: string,
): "neutral" | "teal" | "green" | "red" {
  switch (status) {
    case "running":
      return "teal";
    case "completed":
      return "green";
    case "failed":
      return "red";
    default:
      return "neutral";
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

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 md:px-10">
      <div className="flex flex-col gap-4 border-b border-hairline pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-normal uppercase tracking-[0.22em] text-ink-muted">
            Background Runs
          </p>
          <h1 className="mt-1.5 text-[32px] leading-[1.1] font-medium tracking-[-0.045em] text-ink-display">
            Jobs
          </h1>
          <p className="mt-1 text-[13px] text-ink-secondary">
            Track background documentation generation and sync runs for this
            project.
          </p>
        </div>
        {showGenerateButton && <GenerateDocsButton project={project} />}
      </div>

      <div className="mt-6">
        {jobsQuery.isLoading ? (
          <Spinner label="Loading jobs" />
        ) : jobsQuery.isError ? (
          <AlertBanner tone="error" title="Could not load jobs">
            {jobsQuery.error.message}
          </AlertBanner>
        ) : jobs.length === 0 ? (
          <EmptyState
            icon={<Activity className="h-8 w-8" strokeWidth={1.5} />}
            title="No generation jobs yet"
            description={
              project.github_repo_url
                ? "Run full documentation generation to index your repository and draft initial sections."
                : "Connect a GitHub repository in project settings to generate documentation automatically."
            }
          />
        ) : (
          <div className={`overflow-hidden ${DS_CARD} divide-y divide-hairline-subtle`}>
            {jobs.map((job) => {
              const clampedPct = Math.max(0, Math.min(100, job.progress_pct));
              const fillClass =
                job.status === "failed"
                  ? "bg-status-danger-solid"
                  : job.status === "completed"
                    ? "bg-status-success-fg"
                    : "bg-accent-teal-solid";

              return (
                <div key={job.id} className="p-4 sm:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium text-ink-display">
                        {formatJobType(job.job_type)}
                      </span>
                      <Badge tone={getStatusBadgeTone(job.status)}>
                        {job.status === "running" && (
                          <Loader2
                            className="h-3 w-3 animate-spin"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        )}
                        {formatStatusLabel(job.status)}
                      </Badge>
                    </div>

                    <div className="inline-flex items-center gap-1.5 text-xs text-ink-secondary tabular-nums">
                      <Coins
                        className="h-3.5 w-3.5 text-ink-muted"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>
                        {job.reserved_tokens.toLocaleString()} tokens reserved
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center gap-3">
                    <div
                      role="progressbar"
                      aria-valuenow={clampedPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${formatJobType(job.job_type)} progress`}
                      className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-layer-4"
                    >
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ease-signature ${fillClass}`}
                        style={{ width: `${clampedPct}%` }}
                      />
                    </div>
                    <span className="w-10 shrink-0 text-right font-mono text-xs font-medium text-ink-body tabular-nums">
                      {clampedPct}%
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted tabular-nums">
                    <span>
                      Started:{" "}
                      <time dateTime={job.created_at}>
                        {formatDateTime(job.created_at)}
                      </time>
                    </span>
                    {job.finished_at && (
                      <span>
                        Finished:{" "}
                        <time dateTime={job.finished_at}>
                          {formatDateTime(job.finished_at)}
                        </time>
                      </span>
                    )}
                  </div>

                  {job.status === "failed" && job.error_message && (
                    <AlertBanner tone="error" className="mt-3 text-xs">
                      {job.error_message}
                    </AlertBanner>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
