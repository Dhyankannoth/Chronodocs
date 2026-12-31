import { useEffect, useState } from "react";
import type { ActionUsageOut, DailyUsagePointOut, ProjectUsageOut } from "../../api/types";
import { PieChart3D } from "./PieChart3D";

const ACTION_COLORS: Record<ActionUsageOut["action"], string> = {
  full_gen: "bg-sky-400",
  section_regen: "bg-purple-400",
  webhook_sync: "bg-amber-400",
};

const ACTION_SWATCH: Record<ActionUsageOut["action"], string> = {
  full_gen: "bg-sky-400",
  section_regen: "bg-purple-400",
  webhook_sync: "bg-amber-400",
};

function getGreeting(hour: number): string {
  if (hour < 12) return "Good Morning,";
  if (hour < 17) return "Good Afternoon,";
  return "Good Evening,";
}

const WELCOME_WAVE_PATH =
  "M0 86 C32 82, 38 62, 56 64 C74 66, 76 76, 92 74 C118 71, 122 46, 146 48 C170 50, 174 52, 196 50 C220 48, 220 26, 244 28 C268 30, 274 41, 296 38 C318 35, 322 24, 344 26 C370 28, 384 52, 420 18";

const WELCOME_NODES = [
  { cx: 56, cy: 64, size: 3.5, peak: false },
  { cx: 92, cy: 74, size: 4, peak: false },
  { cx: 146, cy: 48, size: 4.5, peak: true },
  { cx: 196, cy: 50, size: 3.5, peak: false },
  { cx: 244, cy: 28, size: 5, peak: true },
  { cx: 296, cy: 38, size: 3.5, peak: false },
  { cx: 344, cy: 26, size: 5, peak: true },
];

export function WelcomeUsageCard({
  userName,
}: {
  userName?: string | null;
  dailyUsage?: DailyUsagePointOut[];
}) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const firstName = userName?.trim().split(/\s+/)[0] || "there";
  const greeting = getGreeting(now.getHours());
  const timeLabel = now.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <section className="usage-bento-card relative flex h-full min-h-[210px] min-w-0 flex-col justify-between overflow-hidden p-6">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 68% 65% at 70% 94%, rgba(29, 78, 216, 0.2) 0%, rgba(30, 58, 138, 0.09) 46%, transparent 74%), radial-gradient(circle at 92% 14%, rgba(37, 99, 235, 0.09) 0%, transparent 42%)",
        }}
      />

      <div className="relative z-10 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-slate-300">{greeting}</p>
          <p className="mt-1 truncate text-[30px] leading-tight font-medium tracking-[-0.03em] text-white">
            {firstName}
          </p>
          <p className="mt-3 max-w-[220px] text-xs leading-5 text-slate-400">
            Keep your docs sharp and in sync.
          </p>
        </div>

        <span className="shrink-0 rounded-full border border-blue-400/10 bg-[#0d1c3a]/65 px-3 py-1 font-mono text-xs text-slate-200 tabular-nums">
          {timeLabel}
        </span>
      </div>

      <div
        className="pointer-events-none relative -mx-6 -mb-6 mt-2 h-24 w-[calc(100%+3rem)]"
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 420 96"
          preserveAspectRatio="none"
          className="relative h-full w-full overflow-visible"
        >
          <defs>
            <linearGradient
              id="welcome-wave-stroke"
              x1="0%"
              y1="0%"
              x2="100%"
              y2="0%"
            >
              <stop offset="0%" stopColor="#1d4ed8" stopOpacity="0" />
              <stop offset="16%" stopColor="#2563eb" stopOpacity="0.32" />
              <stop offset="45%" stopColor="#38bdf8" stopOpacity="0.88" />
              <stop offset="72%" stopColor="#60a5fa" stopOpacity="0.95" />
              <stop offset="88%" stopColor="#38bdf8" stopOpacity="0.52" />
              <stop offset="100%" stopColor="#1d4ed8" stopOpacity="0" />
            </linearGradient>
            <linearGradient
              id="welcome-wave-fill"
              x1="0%"
              y1="0%"
              x2="0%"
              y2="100%"
            >
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.1" />
              <stop offset="45%" stopColor="#1d4ed8" stopOpacity="0.04" />
              <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
            </linearGradient>
            <filter
              id="welcome-wave-glow"
              x="-10%"
              y="-60%"
              width="120%"
              height="220%"
            >
              <feGaussianBlur stdDeviation="2.5" result="blur" />
            </filter>
          </defs>
          <path
            d={`${WELCOME_WAVE_PATH} L420 96 L0 96 Z`}
            fill="url(#welcome-wave-fill)"
          />
          <path
            d={WELCOME_WAVE_PATH}
            fill="none"
            stroke="url(#welcome-wave-stroke)"
            strokeWidth="3"
            strokeOpacity="0.34"
            vectorEffect="non-scaling-stroke"
            filter="url(#welcome-wave-glow)"
          />
          <path
            d={WELCOME_WAVE_PATH}
            fill="none"
            stroke="url(#welcome-wave-stroke)"
            strokeWidth="1.25"
            vectorEffect="non-scaling-stroke"
          />
        </svg>

        {WELCOME_NODES.map((node, i) => (
          <span
            key={i}
            className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full ${node.peak ? "bg-sky-100" : "bg-sky-200/90"
              }`}
            style={{
              left: `${(node.cx / 420) * 100}%`,
              top: `${(node.cy / 96) * 100}%`,
              width: `${node.size}px`,
              height: `${node.size}px`,
              boxShadow: node.peak
                ? "0 0 4px 0.5px rgba(186, 230, 253, 0.78), 0 0 10px 2px rgba(56, 189, 248, 0.44), 0 0 18px 3px rgba(37, 99, 235, 0.22)"
                : "0 0 3px 0.5px rgba(125, 211, 252, 0.52), 0 0 8px 1.5px rgba(56, 189, 248, 0.26)",
            }}
          />
        ))}
      </div>
    </section>
  );
}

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
  const remainingPct = Math.round(
    Math.min(100, Math.max(0, (tokenBalance / denom) * 100)),
  );
  const reservedPct = Math.min(
    100 - remainingPct,
    Math.max(0, (reservedTokens / denom) * 100),
  );

  const fullRunsLeft = fullGenCap > 0 ? Math.floor(tokenBalance / fullGenCap) : 0;
  const regenRunsLeft =
    sectionRegenCap > 0 ? Math.floor(tokenBalance / sectionRegenCap) : 0;

  const r = 50;
  const circumference = 2 * Math.PI * r;
  const remainDash = (remainingPct / 100) * circumference;
  const reservedDash = (reservedPct / 100) * circumference;

  return (
    <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6 sm:p-7">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-white">Available balance</p>
        <span className="shrink-0 font-mono text-xs text-slate-400 tabular-nums">
          {remainingPct}% left
        </span>
      </div>

      <div className="mt-5 flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-2.5">
            <span className="text-[42px] leading-none font-medium tracking-[-0.035em] text-white tabular-nums sm:text-[46px]">
              {tokenBalance.toLocaleString()}
            </span>
            <span className="text-xs text-slate-400 tabular-nums">
              of {totalGranted.toLocaleString()} tokens
            </span>
          </p>

          <p className="mt-3 max-w-md text-xs leading-5 text-slate-300 tabular-nums">
            {fullRunsLeft > 0
              ? `Enough for ${fullRunsLeft} full repo ${fullRunsLeft === 1 ? "generation" : "generations"} or up to ${regenRunsLeft} section ${regenRunsLeft === 1 ? "refresh" : "refreshes"}`
              : regenRunsLeft > 0
                ? `Enough for up to ${regenRunsLeft} section ${regenRunsLeft === 1 ? "refresh" : "refreshes"} (below the ${fullGenCap.toLocaleString()} hold for full repo generation)`
                : "Low balance — import existing Markdown from GitHub for 0 tokens"}
          </p>

          <div className="mt-6 grid grid-cols-2 gap-y-4 border-t border-white/[0.08] pt-5 tabular-nums sm:flex sm:flex-wrap sm:items-center sm:gap-0 sm:divide-x sm:divide-white/[0.08]">
            <div className="sm:px-6 sm:first:pl-0 sm:last:pr-0">
              <p className="text-xs text-slate-400">Used</p>
              <p className="mt-1 text-lg font-medium text-white">
                {totalSpent.toLocaleString()}
              </p>
            </div>
            <div className="sm:px-6 sm:first:pl-0 sm:last:pr-0">
              <p className="text-xs text-slate-400">Granted</p>
              <p className="mt-1 text-lg font-medium text-white">
                {totalGranted.toLocaleString()}
              </p>
            </div>
            {reservedTokens > 0 && (
              <div className="sm:px-6 sm:first:pl-0 sm:last:pr-0">
                <p className="text-xs text-amber-300/90">In progress</p>
                <p className="mt-1 text-lg font-medium text-amber-200">
                  {reservedTokens.toLocaleString()}
                </p>
              </div>
            )}
          </div>
        </div>

        <div className="relative mx-auto flex h-32 w-32 shrink-0 items-center justify-center sm:mx-0">
          <svg
            viewBox="0 0 128 128"
            className="h-32 w-32 -rotate-90"
            role="img"
            aria-label={`${totalSpent.toLocaleString()} used, ${reservedTokens.toLocaleString()} in progress, ${tokenBalance.toLocaleString()} remaining out of ${totalGranted.toLocaleString()} tokens`}
          >
            <circle
              cx="64"
              cy="64"
              r={r}
              fill="none"
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="8"
            />
            {remainingPct > 0 && (
              <circle
                cx="64"
                cy="64"
                r={r}
                fill="none"
                stroke="#3b82f6"
                strokeWidth="8"
                strokeLinecap="round"
                strokeDasharray={`${remainDash} ${circumference}`}
              />
            )}
            {reservedPct > 0 && (
              <circle
                cx="64"
                cy="64"
                r={r}
                fill="none"
                stroke="#fb923c"
                strokeWidth="8"
                strokeLinecap="round"
                strokeDasharray={`${reservedDash} ${circumference}`}
                strokeDashoffset={-remainDash}
              />
            )}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="text-lg leading-none font-medium text-white tabular-nums">
              {remainingPct}%
            </span>
            <span className="mt-1 text-[11px] text-slate-400">left</span>
          </div>
        </div>
      </div>
    </section>
  );
}

export function RunCapacityCard({
  tokenBalance,
  fullGenCap,
  sectionRegenCap,
  reservedTokens,
}: {
  tokenBalance: number;
  fullGenCap: number;
  sectionRegenCap: number;
  reservedTokens: number;
}) {
  const fullRunsLeft = fullGenCap > 0 ? Math.floor(tokenBalance / fullGenCap) : 0;
  const regenRunsLeft =
    sectionRegenCap > 0 ? Math.floor(tokenBalance / sectionRegenCap) : 0;

  const progress = Math.min(
    1,
    Math.max(0, tokenBalance / Math.max(1, fullGenCap * 2)),
  );
  const r = 50;
  const circumference = 2 * Math.PI * r;
  const dash = progress * circumference;
  const dateLabel = new Date().toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <section className="usage-bento-card flex h-full min-w-0 flex-col items-center justify-between p-6 text-center">
      <div className="flex w-full items-center justify-between gap-2">
        <h1 className="text-sm font-medium text-white">Usage</h1>
        <span className="font-mono text-xs text-slate-400 tabular-nums">
          {dateLabel}
        </span>
      </div>

      <div className="relative my-3 flex h-[124px] w-[124px] items-center justify-center">
        <svg
          viewBox="0 0 124 124"
          className="h-[124px] w-[124px] -rotate-90"
          role="img"
          aria-label={`${fullRunsLeft} full repository generations and ${regenRunsLeft} section refreshes available`}
        >
          <circle
            cx="62"
            cy="62"
            r={r}
            fill="none"
            stroke="rgba(255,255,255,0.09)"
            strokeWidth="7"
          />
          {progress > 0 && (
            <circle
              cx="62"
              cy="62"
              r={r}
              fill="none"
              stroke="#3b82f6"
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={`${dash} ${circumference}`}
            />
          )}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl leading-none font-medium text-white tabular-nums">
            {fullRunsLeft > 0 ? fullRunsLeft : regenRunsLeft}
          </span>
          <span className="mt-1 text-xs text-slate-400">
            {fullRunsLeft > 0
              ? fullRunsLeft === 1
                ? "full run"
                : "full runs"
              : regenRunsLeft === 1
                ? "refresh"
                : "refreshes"}
          </span>
        </div>
      </div>

      <p className="text-center font-mono text-xs text-slate-400 tabular-nums">
        {reservedTokens > 0
          ? `${reservedTokens.toLocaleString()} reserved`
          : `${regenRunsLeft} section refreshes available`}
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
  const [hoveredAction, setHoveredAction] = useState<
    ActionUsageOut["action"] | null
  >(null);
  const [pinnedAction, setPinnedAction] = useState<
    ActionUsageOut["action"] | null
  >(null);

  const activeAction = hoveredAction ?? pinnedAction;

  function togglePin(action: ActionUsageOut["action"]) {
    setPinnedAction((prev) => (prev === action ? null : action));
  }

  return (
    <section
      className={`usage-bento-card flex h-full min-w-0 flex-col p-6 sm:p-7 ${totalSpent > 0 ? "justify-between" : ""
        }`}
    >
      <div>
        <h2 className="text-base font-medium text-white">Where tokens went</h2>
        <p className="mt-1 text-xs text-slate-400">
          Split by generation type{byProject.length > 1 ? " and project" : ""}
        </p>
      </div>

      {totalSpent === 0 ? (
        <div className="mt-6 flex flex-1 items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center text-xs text-slate-400">
          No tokens spent yet. Your breakdown will appear after your first AI run.
        </div>
      ) : (
        <div className="mt-6 flex flex-1 flex-col justify-between gap-5">
          <div>
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
              {byAction.map((row) => {
                if (row.tokens_used <= 0) return null;
                const pct = (row.tokens_used / totalSpent) * 100;
                return (
                  <div
                    key={row.action}
                    className={`h-full border-r border-[#070c18] last:border-r-0 ${ACTION_COLORS[row.action]}`}
                    style={{ width: `${Math.max(pct, 2)}%` }}
                    title={`${row.label}: ${row.tokens_used.toLocaleString()} tokens`}
                  />
                );
              })}
            </div>

            <ul className="mt-4 space-y-1.5">
              {byAction.map((row) => {
                const pct =
                  totalSpent > 0 ? Math.round((row.tokens_used / totalSpent) * 100) : 0;
                const isDimmed =
                  activeAction !== null && activeAction !== row.action;
                const isPinned = pinnedAction === row.action;
                return (
                  <li
                    key={row.action}
                    onMouseEnter={() => setHoveredAction(row.action)}
                    onMouseLeave={() => setHoveredAction(null)}
                    onClick={() => {
                      if (row.tokens_used > 0) togglePin(row.action);
                    }}
                    className={`flex items-center justify-between gap-3 rounded-md px-1.5 py-1 text-xs transition-[opacity,background-color] duration-[150ms] ${
                      row.tokens_used > 0 ? "cursor-pointer hover:bg-white/[0.04]" : ""
                    } ${isPinned ? "bg-white/[0.06]" : ""} ${
                      isDimmed ? "opacity-45" : "opacity-100"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5 text-slate-200">
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${ACTION_SWATCH[row.action]}`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{row.label}</span>
                    </span>
                    <span className="shrink-0 font-mono text-xs font-medium text-white tabular-nums">
                      {row.tokens_used.toLocaleString()}{" "}
                      <span className="font-normal text-slate-400">({pct}%)</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="flex flex-1 items-center justify-center py-1">
            <PieChart3D
              byAction={byAction}
              totalSpent={totalSpent}
              activeAction={activeAction}
              pinnedAction={pinnedAction}
              onHoverAction={setHoveredAction}
              onTogglePin={togglePin}
            />
          </div>

          {byProject.length > 0 && (
            <div className="border-t border-white/[0.08] pt-4">
              <p className="mb-3 text-xs text-slate-400">By project</p>
              <ul className="space-y-3">
                {byProject.slice(0, 5).map((proj) => {
                  const pct = Math.round((proj.tokens_used / totalSpent) * 100);
                  return (
                    <li
                      key={`${proj.project_id ?? "deleted"}-${proj.project_name}`}
                      className="space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex min-w-0 items-center gap-2 text-slate-200">
                          <span className="truncate font-medium">
                            {proj.project_name}
                          </span>
                          {proj.is_deleted && (
                            <span className="font-mono text-xs text-slate-400">
                              deleted
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 font-mono text-slate-300 tabular-nums">
                          {proj.tokens_used.toLocaleString()} ({pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full bg-sky-400"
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

function formatCompactTokens(value: number): string {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)}k`;
  }
  return String(value);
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
  const windowTotal = data.reduce((acc, pt) => acc + pt.tokens_used, 0);
  const peakIndex =
    rawMax > 0 ? data.findIndex((pt) => pt.tokens_used === rawMax) : -1;
  const topTick = niceCeiling(rawMax);
  const midTick = Math.round(topTick / 2);

  const width = 960;
  const height = 230;
  const padLeft = 46;
  const padRight = 16;
  const padTop = 32;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const barStep = data.length > 0 ? plotW / data.length : plotW;
  const barW = Math.min(18, Math.max(6, barStep * 0.36));

  const labelStep = data.length > 16 ? 5 : 2;

  return (
    <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-medium text-white">Usage over time</h2>
          <p className="mt-1 text-xs text-slate-400">
            Daily tokens consumed across all runs
          </p>
        </div>

        <div className="flex items-center gap-4">
          <span className="hidden font-mono text-xs text-slate-400 tabular-nums sm:inline">
            {windowTotal.toLocaleString()} tokens in {windowDays}d
          </span>
          <div
            className="inline-flex shrink-0 items-center rounded-xl border border-white/10 bg-white/[0.05] p-1"
            role="group"
            aria-label="Chart date range"
          >
            {([14, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => onWindowChange(days)}
                aria-pressed={windowDays === days}
                className={`rounded-lg px-3 py-1 font-mono text-xs tabular-nums transition-colors duration-[150ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan ${windowDays === days
                  ? "border border-blue-400/30 bg-blue-500/30 font-medium text-white"
                  : "border border-transparent text-slate-400 hover:text-slate-200"
                  }`}
              >
                {days}d
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-5 w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-56 w-full min-w-[280px]"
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
                  stroke={
                    tick === 0
                      ? "rgba(255, 255, 255, 0.14)"
                      : "rgba(255, 255, 255, 0.06)"
                  }
                  strokeWidth="1"
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="#94a3b8"
                  className="font-mono text-[11px] tabular-nums"
                >
                  {formatCompactTokens(tick)}
                </text>
              </g>
            );
          })}

          {data.map((pt, idx) => {
            const barH =
              pt.tokens_used > 0
                ? Math.max(barW, (pt.tokens_used / topTick) * plotH)
                : 0;
            const x = padLeft + idx * barStep + (barStep - barW) / 2;
            const y = padTop + plotH - barH;
            const isPeak = idx === peakIndex;
            const showLabel =
              idx === 0 ||
              idx === data.length - 1 ||
              (idx % labelStep === 0 && idx < data.length - 2);
            const badgeText = isPeak ? formatCompactTokens(pt.tokens_used) : "";
            const badgeW = Math.max(40, badgeText.length * 8 + 16);
            const badgeX = Math.min(
              width - padRight - badgeW,
              Math.max(padLeft, x + barW / 2 - badgeW / 2),
            );
            const badgeY = Math.max(2, y - 26);

            return (
              <g key={pt.date}>
                <rect
                  x={x}
                  y={padTop}
                  width={barW}
                  height={plotH}
                  rx={barW / 2}
                  fill="rgba(255, 255, 255, 0.04)"
                />
                {barH > 0 && (
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx={barW / 2}
                    fill={isPeak ? "#38bdf8" : "#3b82f6"}
                  >
                    <title>
                      {formatShortDay(pt.date)}: {pt.tokens_used.toLocaleString()} tokens
                    </title>
                  </rect>
                )}
                {isPeak && (
                  <g>
                    <rect
                      x={badgeX}
                      y={badgeY}
                      width={badgeW}
                      height="20"
                      rx="6"
                      fill="rgba(15, 23, 42, 0.92)"
                      stroke="rgba(255, 255, 255, 0.14)"
                      strokeWidth="1"
                    />
                    <text
                      x={badgeX + badgeW / 2}
                      y={badgeY + 14}
                      textAnchor="middle"
                      fill="#ffffff"
                      className="font-mono text-[11px] font-medium tabular-nums"
                    >
                      {badgeText}
                    </text>
                  </g>
                )}
                {showLabel && (
                  <text
                    x={x + barW / 2}
                    y={height - 8}
                    textAnchor="middle"
                    fill={isPeak ? "#e2e8f0" : "#94a3b8"}
                    className="font-mono text-[11px]"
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
