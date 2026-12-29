import { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { getUsageSummary, listUsageActivity } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { UsageActionGroup, UsageRecommendationOut } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AlertBanner, Spinner } from "../../components/ui";
import { UsageActivityList } from "./UsageActivityList";
import {
  DailyUsageChart,
  RunCapacityCard,
  TokenBudgetBar,
  UsageBreakdownCard,
  WelcomeUsageCard,
} from "./UsageCharts";

const PAGE_LIMIT = 15;

function RecommendationRow({ rec }: { rec: UsageRecommendationOut }) {
  const dotClass =
    rec.tone === "warning"
      ? "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]"
      : rec.tone === "tip"
        ? "bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.65)]"
        : "bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.65)]";

  return (
    <article className="py-4 first:pt-0 last:pb-0">
      <div className="flex items-start gap-3">
        <span
          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dotClass}`}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-white">{rec.title}</h3>
          <p className="mt-1 text-xs leading-5 text-slate-300">
            {rec.description}
          </p>
          {rec.action_label && rec.action_path && (
            <Link
              to={rec.action_path}
              className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-sky-300 transition-colors duration-[150ms] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
            >
              <span>{rec.action_label}</span>
              <ArrowUpRight className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

export function UsageDashboardPage() {
  const { user } = useAuth();
  const [windowDays, setWindowDays] = useState<14 | 30>(14);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [selectedAction, setSelectedAction] = useState<UsageActionGroup | "">("");
  const [offset, setOffset] = useState(0);

  const summaryQuery = useQuery({
    queryKey: queryKeys.usageSummary(windowDays),
    queryFn: () => getUsageSummary(windowDays),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  const activityQuery = useQuery({
    queryKey: queryKeys.usageActivity({
      project_id: selectedProjectId || undefined,
      action: selectedAction || undefined,
      limit: PAGE_LIMIT,
      offset,
    }),
    queryFn: () =>
      listUsageActivity({
        project_id: selectedProjectId || undefined,
        action: selectedAction || undefined,
        limit: PAGE_LIMIT,
        offset,
      }),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  const summary = summaryQuery.data;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      {summaryQuery.isLoading ? (
          <div className="usage-bento-card p-8">
            <Spinner label="Loading usage summary" />
          </div>
        ) : summaryQuery.isError ? (
          <AlertBanner tone="error" title="Could not load usage summary">
            {summaryQuery.error.message}
          </AlertBanner>
        ) : summary ? (
          <div className="space-y-6">
            <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="min-w-0 lg:col-span-7">
                <WelcomeUsageCard
                  userName={user?.name}
                  dailyUsage={summary.daily_usage}
                />
              </div>
              <div className="min-w-0 lg:col-span-5">
                <RunCapacityCard
                  tokenBalance={summary.token_balance}
                  fullGenCap={summary.full_gen_cap}
                  sectionRegenCap={summary.section_regen_cap}
                  reservedTokens={summary.reserved_tokens}
                />
              </div>
            </div>

            <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="min-w-0 lg:col-span-7">
                <TokenBudgetBar
                  tokenBalance={summary.token_balance}
                  reservedTokens={summary.reserved_tokens}
                  totalGranted={summary.total_granted}
                  totalSpent={summary.total_spent}
                  fullGenCap={summary.full_gen_cap}
                  sectionRegenCap={summary.section_regen_cap}
                />
              </div>
              <div className="min-w-0 lg:col-span-5">
                <UsageBreakdownCard
                  byAction={summary.by_action}
                  byProject={summary.by_project}
                  totalSpent={summary.total_spent}
                />
              </div>
            </div>

            <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
              <div
                className={`min-w-0 ${
                  summary.recommendations.length > 0
                    ? "lg:col-span-7"
                    : "lg:col-span-12"
                }`}
              >
                <DailyUsageChart
                  data={summary.daily_usage}
                  windowDays={windowDays}
                  onWindowChange={setWindowDays}
                />
              </div>

              {summary.recommendations.length > 0 && (() => {
                const hasWarning = summary.recommendations.some(
                  (rec) => rec.tone === "warning",
                );
                return (
                  <div className="min-w-0 lg:col-span-5">
                    <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6">
                      <div>
                        <div className="flex items-center justify-between gap-3">
                          <h2 className="text-base font-medium text-white">
                            Recommended next steps
                          </h2>
                          <span
                            className={`usage-bento-pill inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 font-mono text-xs tabular-nums ${
                              hasWarning ? "text-amber-200" : "text-sky-200"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                hasWarning ? "bg-amber-400" : "bg-sky-400"
                              }`}
                              aria-hidden="true"
                            />
                            <span>{hasWarning ? "Needs attention" : "On track"}</span>
                          </span>
                        </div>
                        <div className="mt-5 divide-y divide-white/[0.08]">
                          {summary.recommendations.map((rec) => (
                            <RecommendationRow key={rec.id} rec={rec} />
                          ))}
                        </div>
                      </div>

                      <dl className="mt-6 space-y-2 border-t border-white/[0.08] pt-4 text-xs tabular-nums">
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-400">Section refresh</dt>
                          <dd className="font-mono text-slate-200">
                            up to {summary.section_regen_cap.toLocaleString()} tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-400">Full repo generation</dt>
                          <dd className="font-mono text-slate-200">
                            up to {summary.full_gen_cap.toLocaleString()} tokens
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-400">GitHub Markdown import</dt>
                          <dd className="font-mono text-sky-300">0 tokens</dd>
                        </div>
                      </dl>
                    </section>
                  </div>
                );
              })()}
            </div>

            <UsageActivityList
              activity={activityQuery.data}
              isLoading={activityQuery.isLoading}
              isError={activityQuery.isError}
              errorMessage={activityQuery.error?.message}
              projects={summary.by_project}
              selectedProjectId={selectedProjectId}
              selectedAction={selectedAction}
              offset={offset}
              limit={PAGE_LIMIT}
              onProjectChange={(pid) => {
                setSelectedProjectId(pid);
                setOffset(0);
              }}
              onActionChange={(act) => {
                setSelectedAction(act);
                setOffset(0);
              }}
              onOffsetChange={setOffset}
            />
          </div>
      ) : null}
    </div>
  );
}
