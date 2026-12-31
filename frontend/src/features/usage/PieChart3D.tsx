import { useId, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { ActionUsageOut } from "../../api/types";

interface SlicePalette {
  top: string;
  topLight: string;
  side: string;
  sideDark: string;
  rim: string;
}

const SLICE_PALETTES: Record<ActionUsageOut["action"], SlicePalette> = {
  full_gen: {
    top: "#38bdf8",
    topLight: "#7dd3fc",
    side: "#0284c7",
    sideDark: "#0c4a6e",
    rim: "#bae6fd",
  },
  section_regen: {
    top: "#c084fc",
    topLight: "#d8b4fe",
    side: "#7e22ce",
    sideDark: "#4c1d95",
    rim: "#e9d5ff",
  },
  webhook_sync: {
    top: "#fbbf24",
    topLight: "#fde68a",
    side: "#b45309",
    sideDark: "#78350f",
    rim: "#fef3c7",
  },
};

const CX = 130;
const CY = 76;
const RX = 94;
const RY = 48;
const DEPTH = 26;
const TWO_PI = Math.PI * 2;

function pointOnEllipse(angle: number, yOffset = 0): { x: number; y: number } {
  return {
    x: CX + RX * Math.cos(angle),
    y: CY + RY * Math.sin(angle) + yOffset,
  };
}

/**
 * Intersects an arc [start, end] (0 < end - start <= 2π) with the front-facing
 * bottom hemisphere [0, π] where sin(θ) >= 0 so extruded outer walls draw cleanly.
 */
function clipFrontHemisphere(
  start: number,
  end: number,
): Array<[number, number]> {
  let s = start % TWO_PI;
  if (s < 0) s += TWO_PI;
  const span = Math.min(TWO_PI, Math.max(0, end - start));
  const rawIntervals: Array<[number, number]> =
    s + span <= TWO_PI
      ? [[s, s + span]]
      : [
          [s, TWO_PI],
          [0, s + span - TWO_PI],
        ];

  const clipped: Array<[number, number]> = [];
  for (const [a, b] of rawIntervals) {
    const lo = Math.max(0, a);
    const hi = Math.min(Math.PI, b);
    if (hi - lo > 0.001) {
      clipped.push([lo, hi]);
    }
  }
  return clipped;
}

function buildTopSectorPath(start: number, end: number): string {
  const p1 = pointOnEllipse(start);
  const p2 = pointOnEllipse(end);
  const largeArc = end - start > Math.PI ? 1 : 0;
  return [
    `M ${CX.toFixed(2)} ${CY.toFixed(2)}`,
    `L ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${RX} ${RY} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function buildOuterWallPath(a: number, b: number): string {
  const t1 = pointOnEllipse(a, 0);
  const t2 = pointOnEllipse(b, 0);
  const b2 = pointOnEllipse(b, DEPTH);
  const b1 = pointOnEllipse(a, DEPTH);
  return [
    `M ${t1.x.toFixed(2)} ${t1.y.toFixed(2)}`,
    `A ${RX} ${RY} 0 0 1 ${t2.x.toFixed(2)} ${t2.y.toFixed(2)}`,
    `L ${b2.x.toFixed(2)} ${b2.y.toFixed(2)}`,
    `A ${RX} ${RY} 0 0 0 ${b1.x.toFixed(2)} ${b1.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function buildRadialWallPath(angle: number): string {
  const topEdge = pointOnEllipse(angle, 0);
  const bottomEdge = pointOnEllipse(angle, DEPTH);
  return [
    `M ${CX.toFixed(2)} ${CY.toFixed(2)}`,
    `L ${topEdge.x.toFixed(2)} ${topEdge.y.toFixed(2)}`,
    `L ${bottomEdge.x.toFixed(2)} ${bottomEdge.y.toFixed(2)}`,
    `L ${CX.toFixed(2)} ${(CY + DEPTH).toFixed(2)}`,
    "Z",
  ].join(" ");
}

export interface PieChart3DProps {
  byAction: ActionUsageOut[];
  totalSpent: number;
  activeAction: ActionUsageOut["action"] | null;
  pinnedAction: ActionUsageOut["action"] | null;
  onHoverAction: (action: ActionUsageOut["action"] | null) => void;
  onTogglePin: (action: ActionUsageOut["action"]) => void;
}

export function PieChart3D({
  byAction,
  totalSpent,
  activeAction,
  pinnedAction,
  onHoverAction,
  onTogglePin,
}: PieChart3DProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [tilt, setTilt] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const activeRows = useMemo(
    () => byAction.filter((row) => row.tokens_used > 0),
    [byAction],
  );

  const slices = useMemo(() => {
    if (activeRows.length === 0 || totalSpent <= 0) return [];
    let angle = -Math.PI / 2;
    const computed = activeRows.map((row) => {
      const share = row.tokens_used / totalSpent;
      const span = share * TWO_PI;
      const start = angle;
      const end = angle + span;
      const mid = start + span / 2;
      angle = end;
      return {
        row,
        pct: Math.round(share * 100),
        start,
        end,
        mid,
        depthKey: Math.sin(mid),
        frontArcs: clipFrontHemisphere(start, end),
      };
    });
    // Back-to-front painter's order so nearer slices overlap farther slices
    return computed.sort((a, b) => a.depthKey - b.depthKey);
  }, [activeRows, totalSpent]);

  const activeRow = activeAction
    ? byAction.find((row) => row.action === activeAction) ?? null
    : null;
  const activePct =
    activeRow && totalSpent > 0
      ? Math.round((activeRow.tokens_used / totalSpent) * 100)
      : 0;

  const ariaSummary = activeRows
    .map(
      (row) =>
        `${row.label}: ${row.tokens_used.toLocaleString()} tokens (${Math.round(
          (row.tokens_used / Math.max(1, totalSpent)) * 100,
        )}%)`,
    )
    .join(", ");

  function handlePointerMove(event: MouseEvent<HTMLDivElement>) {
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
    setTilt({
      x: Math.max(-6, Math.min(6, -ny * 5.5)),
      y: Math.max(-8, Math.min(8, nx * 7.5)),
    });
  }

  function handlePointerLeave() {
    setTilt({ x: 0, y: 0 });
    onHoverAction(null);
  }

  function handleSliceKeyDown(
    event: KeyboardEvent<SVGGElement>,
    action: ActionUsageOut["action"],
  ) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onTogglePin(action);
    }
  }

  const isSingle = activeRows.length === 1;
  const singleRow = isSingle ? activeRows[0] : null;
  const isTilted = tilt.x !== 0 || tilt.y !== 0;

  return (
    <div className="flex w-full flex-col items-center gap-2">
      <div
        onMouseMove={handlePointerMove}
        onMouseLeave={handlePointerLeave}
        className="w-full max-w-[264px]"
      >
        <div
          style={{
            transform: `perspective(700px) rotateX(${tilt.x.toFixed(2)}deg) rotateY(${tilt.y.toFixed(2)}deg)`,
            transition: isTilted
              ? "transform 90ms linear"
              : "transform 280ms cubic-bezier(0.22, 1, 0.36, 1)",
            transformStyle: "preserve-3d",
          }}
        >
          <svg
            viewBox="0 0 260 184"
            className="h-auto w-full select-none overflow-visible"
            role="group"
            aria-label={`3D token breakdown pie chart: ${ariaSummary}`}
            data-testid="usage-breakdown-pie"
          >
            <defs>
              {(Object.keys(SLICE_PALETTES) as ActionUsageOut["action"][]).map(
                (action) => {
                  const pal = SLICE_PALETTES[action];
                  return (
                    <g key={action}>
                      <linearGradient
                        id={`pie3d-top-${uid}-${action}`}
                        x1="15%"
                        y1="10%"
                        x2="85%"
                        y2="90%"
                      >
                        <stop offset="0%" stopColor={pal.topLight} />
                        <stop offset="100%" stopColor={pal.top} />
                      </linearGradient>
                      <linearGradient
                        id={`pie3d-side-${uid}-${action}`}
                        x1="0%"
                        y1="0%"
                        x2="100%"
                        y2="0%"
                      >
                        <stop offset="0%" stopColor={pal.sideDark} />
                        <stop offset="48%" stopColor={pal.side} />
                        <stop offset="100%" stopColor={pal.sideDark} />
                      </linearGradient>
                    </g>
                  );
                },
              )}
            </defs>

            {/* Soft neutral grounding shadow */}
            <ellipse
              cx={CX}
              cy={CY + DEPTH + 6}
              rx={RX - 2}
              ry={RY - 3}
              fill="rgba(0, 0, 0, 0.42)"
            />

            {isSingle && singleRow ? (
              <g
                role="button"
                tabIndex={0}
                aria-label={`${singleRow.label}: ${singleRow.tokens_used.toLocaleString()} tokens (100%)`}
                aria-pressed={pinnedAction === singleRow.action}
                onMouseEnter={() => onHoverAction(singleRow.action)}
                onMouseLeave={() => onHoverAction(null)}
                onFocus={() => onHoverAction(singleRow.action)}
                onBlur={() => onHoverAction(null)}
                onClick={() => onTogglePin(singleRow.action)}
                onKeyDown={(e) => handleSliceKeyDown(e, singleRow.action)}
                className="cursor-pointer outline-none focus-visible:opacity-95"
                style={{
                  transform:
                    activeAction === singleRow.action
                      ? "translateY(-5px)"
                      : "translateY(0px)",
                  transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              >
                <title>
                  {singleRow.label}: {singleRow.tokens_used.toLocaleString()} tokens (100%)
                </title>
                <path
                  d={buildOuterWallPath(0, Math.PI)}
                  fill={`url(#pie3d-side-${uid}-${singleRow.action})`}
                />
                <ellipse
                  cx={CX}
                  cy={CY}
                  rx={RX}
                  ry={RY}
                  fill={`url(#pie3d-top-${uid}-${singleRow.action})`}
                  stroke={SLICE_PALETTES[singleRow.action].rim}
                  strokeOpacity="0.45"
                  strokeWidth="0.9"
                />
              </g>
            ) : (
              slices.map(({ row, pct, start, end, mid, frontArcs }) => {
                const pal = SLICE_PALETTES[row.action];
                const isSelected = activeAction === row.action;
                const isDimmed = activeAction !== null && !isSelected;
                const dx = isSelected ? Math.cos(mid) * 9 : 0;
                const dy = isSelected ? Math.sin(mid) * 5 - 4 : 0;

                return (
                  <g
                    key={row.action}
                    role="button"
                    tabIndex={0}
                    aria-label={`${row.label}: ${row.tokens_used.toLocaleString()} tokens (${pct}%)`}
                    aria-pressed={pinnedAction === row.action}
                    onMouseEnter={() => onHoverAction(row.action)}
                    onMouseLeave={() => onHoverAction(null)}
                    onFocus={() => onHoverAction(row.action)}
                    onBlur={() => onHoverAction(null)}
                    onClick={() => onTogglePin(row.action)}
                    onKeyDown={(e) => handleSliceKeyDown(e, row.action)}
                    className={`cursor-pointer outline-none ${
                      isDimmed ? "opacity-45" : "opacity-100"
                    }`}
                    style={{
                      transform: `translate(${dx.toFixed(2)}px, ${dy.toFixed(2)}px)`,
                      transition:
                        "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                  >
                    <title>
                      {row.label}: {row.tokens_used.toLocaleString()} tokens ({pct}%)
                    </title>

                    {/* Inner cut walls revealed when the slice pops out */}
                    <path d={buildRadialWallPath(start)} fill={pal.sideDark} />
                    <path d={buildRadialWallPath(end)} fill={pal.sideDark} />

                    {/* Extruded outer front curved wall */}
                    {frontArcs.map(([a, b], idx) => (
                      <path
                        key={idx}
                        d={buildOuterWallPath(a, b)}
                        fill={`url(#pie3d-side-${uid}-${row.action})`}
                      />
                    ))}

                    {/* Top lit sector */}
                    <path
                      d={buildTopSectorPath(start, end)}
                      fill={`url(#pie3d-top-${uid}-${row.action})`}
                      stroke={pal.rim}
                      strokeOpacity={isSelected ? "0.85" : "0.45"}
                      strokeWidth={isSelected ? "1.1" : "0.8"}
                      strokeLinejoin="round"
                    />
                  </g>
                );
              })
            )}
          </svg>
        </div>
      </div>

      {/* Compact interactive readout strip */}
      <div
        className="flex min-h-[36px] w-full items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-white/[0.025] px-3 py-1.5 text-xs"
        data-testid="usage-pie-readout"
      >
        {activeRow ? (
          <>
            <span className="flex min-w-0 items-center gap-2 text-slate-200">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: SLICE_PALETTES[activeRow.action].top }}
                aria-hidden="true"
              />
              <span className="truncate font-medium">{activeRow.label}</span>
            </span>
            <span className="shrink-0 font-mono text-[11px] text-white tabular-nums">
              {activeRow.tokens_used.toLocaleString()} ({activePct}%) ·{" "}
              <span className="text-slate-400">
                {activeRow.run_count}{" "}
                {activeRow.run_count === 1 ? "run" : "runs"}
              </span>
            </span>
          </>
        ) : (
          <>
            <span className="font-mono text-[11px] text-slate-300 tabular-nums">
              {totalSpent.toLocaleString()} tokens total
            </span>
            <span className="text-[11px] text-slate-500">
              Hover or click a slice
            </span>
          </>
        )}
      </div>
    </div>
  );
}
