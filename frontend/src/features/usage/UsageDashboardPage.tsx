import { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Info, Lightbulb } from "lucide-react";
import { getUsageSummary, listUsageActivity } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { UsageActionGroup, UsageRecommendationOut } from "../../api/types";
import { AlertBanner, Spinner } from "../../components/ui";
import { UsageActivityList } from "./UsageActivityList";
import {
  DailyUsageChart,
  TokenBudgetBar,
  UsageBreakdownCard,
} from "./UsageCharts";

const PAGE_LIMIT = 15;

function RecommendationCard({ rec }: { rec: UsageRecommendationOut }) {
  const Icon =
    rec.tone === "warning"
      ? AlertTriangle
      : rec.tone === "tip"
        ? Lightbulb
        : Info;
  const iconClass =
    rec.tone === "warning"
      ? "text-amber-700"
      : rec.tone === "tip"
        ? "text-teal-700"
        : "text-zinc-500";
  const borderClass =
    rec.tone === "warning" ? "border-amber-200 bg-amber-50/40" : "border-stone-200 bg-white";

  return (
    <article className={`rounded-xl border p-4 ${borderClass}`}>
      <div className="flex items-start gap-2.5">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconClass}`} strokeWidth={1.5} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-zinc-900">{rec.title}</h3>
          <p className="mt-1 text-xs leading-relaxed text-zinc-600">
            {rec.description}
          </p>
          {rec.action_label && rec.action_path && (
            <Link
              to={rec.action_path}
              className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
            >
              <span>{rec.action_label}</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

export function UsageDashboardPage() {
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
    <div className="mx-auto max-w-5xl px-6 py-8 md:px-10">
      <div className="border-b border-stone-200 pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          Usage
        </h1>
        <p className="mt-1 text-sm text-zinc-600">
          See how many LLM tokens you have left, where each token went, and how to stretch your budget.
        </p>
      </div>

      {summaryQuery.isLoading ? (
        <Spinner label="Loading usage summary" />
      ) : summaryQuery.isError ? (
        <div className="mt-6">
          <AlertBanner tone="error" title="Could not load usage summary">
            {summaryQuery.error.message}
          </AlertBanner>
        </div>
      ) : summary ? (
        <div className="mt-6 space-y-6">
          {/* Block 1: Token Budget Bar */}
          <TokenBudgetBar
            tokenBalance={summary.token_balance}
            reservedTokens={summary.reserved_tokens}
            totalGranted={summary.total_granted}
            totalSpent={summary.total_spent}
            fullGenCap={summary.full_gen_cap}
            sectionRegenCap={summary.section_regen_cap}
          />

          {/* Block 2: Two simple visual diagrams */}
          <div className="grid gap-6 lg:grid-cols-2">
            <UsageBreakdownCard
              byAction={summary.by_action}
              byProject={summary.by_project}
              totalSpent={summary.total_spent}
            />
            <DailyUsageChart
              data={summary.daily_usage}
              windowDays={windowDays}
              onWindowChange={setWindowDays}
            />
          </div>

          {/* Block 3: Expandable "Where each token went" receipts */}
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

          {/* Block 4: Recommended paths on usage */}
          {summary.recommendations.length > 0 && (
            <section className="space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900">
                  Recommended next steps
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Suggestions based on your current token balance and recent runs.
                </p>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                {summary.recommendations.map((rec) => (
                  <RecommendationCard key={rec.id} rec={rec} />
                ))}
              </div>
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
}
