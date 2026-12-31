import { useMemo } from "react";
import { diffLines } from "diff";

interface DiffLine {
  type: "added" | "removed" | "context";
  text: string;
}

function buildDiffLines(oldText: string, newText: string): {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
} {
  const parts = diffLines(oldText, newText);
  const lines: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;

  for (const part of parts) {
    const rawLines = part.value.split("\n");
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
      rawLines.pop();
    }

    const type: DiffLine["type"] = part.added
      ? "added"
      : part.removed
        ? "removed"
        : "context";

    for (const text of rawLines) {
      lines.push({ type, text });
      if (type === "added") addedCount += 1;
      if (type === "removed") removedCount += 1;
    }
  }

  return { lines, addedCount, removedCount };
}

export function DiffViewer({
  oldText,
  newText,
  label = "Proposed changes",
}: {
  oldText: string;
  newText: string;
  label?: string;
}) {
  const { lines, addedCount, removedCount } = useMemo(
    () => buildDiffLines(oldText, newText),
    [oldText, newText],
  );

  if (oldText === newText) {
    return (
      <div className="rounded-[8px] border border-white/[0.08] bg-black/35 px-4 py-3 text-xs text-slate-400">
        No content differences detected
      </div>
    );
  }

  return (
    <div
      className="min-w-0 overflow-hidden rounded-[8px] border border-white/[0.08] bg-black/35"
      aria-label={label}
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.03] px-4 py-2 text-xs text-slate-300">
        <span className="font-mono font-medium text-slate-300">{label}</span>
        <span className="flex items-center gap-2 font-mono tabular-nums">
          <span className="text-diff-added-gutter">+{addedCount}</span>
          <span className="text-diff-removed-gutter">-{removedCount}</span>
        </span>
      </div>
      <div className="overflow-x-auto">
        <div className="min-w-fit font-mono text-xs leading-[1.6]">
          {lines.map((line, idx) => {
            const prefix =
              line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
            const rowClass =
              line.type === "added"
                ? "bg-diff-added-bg text-diff-added-fg"
                : line.type === "removed"
                  ? "bg-diff-removed-bg text-diff-removed-fg"
                  : "bg-transparent text-slate-300";
            const gutterClass =
              line.type === "added"
                ? "text-diff-added-gutter"
                : line.type === "removed"
                  ? "text-diff-removed-gutter"
                  : "text-ink-muted";

            return (
              <div
                key={idx}
                data-diff-type={line.type}
                className={`flex min-w-full px-2 py-0.5 ${rowClass}`}
              >
                <span
                  className={`w-5 shrink-0 select-none text-center ${gutterClass}`}
                  aria-hidden="true"
                >
                  {prefix}
                </span>
                <span className="sr-only">
                  {line.type === "added"
                    ? "Added: "
                    : line.type === "removed"
                      ? "Removed: "
                      : ""}
                </span>
                <span className="whitespace-pre pr-3">{line.text || " "}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
