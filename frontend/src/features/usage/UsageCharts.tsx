import type { ActionUsageOut, DailyUsagePointOut, ProjectUsageOut } from "../../api/types";

const ACTION_COLORS: Record<ActionUsageOut["action"], string> = {
  full_gen: "bg-teal-700",
  section_regen: "bg-zinc-700",
  webhook_sync: "bg-stone-400",
};

const ACTION_SWATCH: Record<ActionUsageOut["action"], string> = {
  full_gen: "bg-teal-700",
  section_regen: "bg-zinc-700",
  webhook_sync: "bg-stone-400",
};

export function TokenBudgetBar({
  tokenBalance,
  reservedTokens,
  totalGranted,
  totalSpent,
  fullGenCap,
  sectionRegenCap,
}: {
  tokenBalance: number;
  reservedTokens: number;
  totalGranted: number;
  totalSpent: number;
  fullGenCap: number;
  sectionRegenCap: number;
}) {
  const denom = Math.max(1, totalGranted);
  const spentPct = Math.min(100, (totalSpent / denom) * 100);
  const reservedPct = Math.min(100 - spentPct, (reservedTokens / denom) * 100);

  const fullRunsLeft = fullGenCap > 0 ? Math.floor(tokenBalance / fullGenCap) : 0;
  const regenRunsLeft =
    sectionRegenCap > 0 ? Math.floor(tokenBalance / sectionRegenCap) : 0;

  return (
    <section className="rounded-xl border border-stone-200 bg-white p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium text-zinc-500">Available balance</p>
          <p className="mt-1 flex items-baseline gap-2">
            <span className="text-3xl font-semibold tracking-tight text-zinc-900 tabular-nums">
              {tokenBalance.toLocaleString()}
            </span>
            <span className="text-sm text-zinc-500 tabular-nums">
              of {totalGranted.toLocaleString()} tokens left
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-600 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-teal-700" aria-hidden="true" />
            Used: <strong className="font-medium text-zinc-900">{totalSpent.toLocaleString()}</strong>
          </span>
          {reservedTokens > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
              In progress:{" "}
              <strong className="font-medium text-zinc-900">
                {reservedTokens.toLocaleString()}
              </strong>
            </span>
          )}
        </div>
      </div>

      <div
        className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-stone-100"
        role="img"
        aria-label={`${totalSpent.toLocaleString()} used, ${reservedTokens.toLocaleString()} in progress, ${tokenBalance.toLocaleString()} remaining out of ${totalGranted.toLocaleString()} tokens`}
      >
        {spentPct > 0 && (
          <div
            className="h-full bg-teal-700 transition-[width]"
            style={{ width: `${Math.max(spentPct, 1)}%` }}
          />
        )}
        {reservedPct > 0 && (
          <div
            className="h-full bg-amber-500 transition-[width]"
            style={{ width: `${Math.max(reservedPct, 1)}%` }}
          />
        )}
      </div>

      <p className="mt-3 text-xs text-zinc-600 tabular-nums">
        {fullRunsLeft > 0
          ? `Enough for ${fullRunsLeft} full repo ${fullRunsLeft === 1 ? "generation" : "generations"} or up to ${regenRunsLeft} section ${regenRunsLeft === 1 ? "refresh" : "refreshes"}.`
          : regenRunsLeft > 0
            ? `Enough for up to ${regenRunsLeft} section ${regenRunsLeft === 1 ? "refresh" : "refreshes"} (below the ${fullGenCap.toLocaleString()} hold for full repo generation).`
            : "Low balance. Import existing Markdown from GitHub for 0 tokens."}
      </p>
    </section>
  );
}

export function UsageBreakdownCard({
  byAction,
  byProject,
  totalSpent,
}: {
  byAction: ActionUsageOut[];
  byProject: ProjectUsageOut[];
  totalSpent: number;
}) {
  return (
    <section className="rounded-xl border border-stone-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-zinc-900">Where tokens went</h2>
      <p className="mt-0.5 text-xs text-zinc-500">
        Split by generation type{byProject.length > 1 ? " and project" : ""}.
      </p>

      {totalSpent === 0 ? (
        <div className="mt-6 rounded-lg border border-dashed border-stone-200 bg-stone-50/50 px-4 py-8 text-center text-xs text-zinc-500">
          No tokens spent yet. Your breakdown will appear after your first AI run.
        </div>
      ) : (
        <div className="mt-5 space-y-5">
          <div>
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-stone-100">
              {byAction.map((row) => {
                if (row.tokens_used <= 0) return null;
                const pct = (row.tokens_used / totalSpent) * 100;
                return (
                  <div
                    key={row.action}
                    className={`h-full border-r border-white last:border-r-0 ${ACTION_COLORS[row.action]}`}
                    style={{ width: `${Math.max(pct, 2)}%` }}
                    title={`${row.label}: ${row.tokens_used.toLocaleString()} tokens`}
                  />
                );
              })}
            </div>

            <ul className="mt-3 space-y-2">
              {byAction.map((row) => {
                const pct = totalSpent > 0 ? Math.round((row.tokens_used / totalSpent) * 100) : 0;
                return (
                  <li
                    key={row.action}
                    className="flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-2 text-zinc-700">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-sm ${ACTION_SWATCH[row.action]}`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{row.label}</span>
                    </span>
                    <span className="shrink-0 font-medium text-zinc-900 tabular-nums">
                      {row.tokens_used.toLocaleString()}{" "}
                      <span className="font-normal text-zinc-500">({pct}%)</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          {byProject.length > 0 && (
            <div className="border-t border-stone-100 pt-4">
              <p className="mb-2.5 text-xs font-medium text-zinc-500">By project</p>
              <ul className="space-y-2">
                {byProject.slice(0, 5).map((proj) => {
                  const pct = Math.round((proj.tokens_used / totalSpent) * 100);
                  return (
                    <li key={`${proj.project_id ?? "deleted"}-${proj.project_name}`} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex min-w-0 items-center gap-1.5 text-zinc-800">
                          <span className="truncate font-medium">{proj.project_name}</span>
                          {proj.is_deleted && (
                            <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px] text-zinc-500">
                              Deleted
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-zinc-700 tabular-nums">
                          {proj.tokens_used.toLocaleString()} ({pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                        <div
                          className="h-full rounded-full bg-zinc-800"
                          style={{ width: `${Math.max(pct, 2)}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function formatShortDay(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function niceCeiling(maxValue: number): number {
  if (maxValue <= 0) return 1000;
  const magnitude = Math.pow(10, Math.floor(Math.log10(maxValue)));
  const normalized = maxValue / magnitude;
  if (normalized <= 1) return magnitude;
  if (normalized <= 2) return 2 * magnitude;
  if (normalized <= 5) return 5 * magnitude;
  return 10 * magnitude;
}

export function DailyUsageChart({
  data,
  windowDays,
  onWindowChange,
}: {
  data: DailyUsagePointOut[];
  windowDays: 14 | 30;
  onWindowChange: (days: 14 | 30) => void;
}) {
  const rawMax = data.reduce((acc, pt) => Math.max(acc, pt.tokens_used), 0);
  const topTick = niceCeiling(rawMax);
  const midTick = Math.round(topTick / 2);

  const width = 520;
  const height = 180;
  const padLeft = 48;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const barStep = data.length > 0 ? plotW / data.length : plotW;
  const barW = Math.max(4, barStep * 0.62);

  const labelStep = data.length > 16 ? 7 : 4;

  return (
    <section className="rounded-xl border border-stone-200 bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">Usage over time</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Daily tokens consumed across all runs.
          </p>
        </div>

        <div
          className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5"
          role="group"
          aria-label="Chart date range"
        >
          {([14, 30] as const).map((days) => (
            <button
              key={days}
              type="button"
              onClick={() => onWindowChange(days)}
              aria-pressed={windowDays === days}
              className={`rounded-md px-2.5 py-1 text-xs font-medium tabular-nums transition-colors ${
                windowDays === days
                  ? "bg-white text-zinc-900 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-900"
              }`}
            >
              {days}d
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-44 w-full min-w-[320px]"
          role="img"
          aria-label={`Daily token usage over the last ${windowDays} days`}
        >
          {[0, midTick, topTick].map((tick) => {
            const y = padTop + plotH - (tick / topTick) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  stroke={tick === 0 ? "#d6d3d1" : "#e7e5e4"}
                  strokeWidth="1"
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-zinc-500 text-[10px] tabular-nums"
                >
                  {tick >= 1000 ? `${(tick / 1000).toFixed(tick % 1000 === 0 ? 0 : 1)}k` : tick}
                </text>
              </g>
            );
          })}

          {data.map((pt, idx) => {
            const barH = pt.tokens_used > 0 ? Math.max(3, (pt.tokens_used / topTick) * plotH) : 0;
            const x = padLeft + idx * barStep + (barStep - barW) / 2;
            const y = padTop + plotH - barH;
            const showLabel = idx === 0 || idx === data.length - 1 || idx % labelStep === 0;
            return (
              <g key={pt.date}>
                {barH > 0 ? (
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx="1"
                    className="fill-teal-700"
                  >
                    <title>
                      {formatShortDay(pt.date)}: {pt.tokens_used.toLocaleString()} tokens
                    </title>
                  </rect>
                ) : (
                  <line
                    x1={x}
                    x2={x + barW}
                    y1={padTop + plotH}
                    y2={padTop + plotH}
                    stroke="#d6d3d1"
                    strokeWidth="1"
                  />
                )}
                {showLabel && (
                  <text
                    x={x + barW / 2}
                    y={height - 8}
                    textAnchor="middle"
                    className="fill-zinc-500 text-[10px]"
                  >
                    {formatShortDay(pt.date)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}
