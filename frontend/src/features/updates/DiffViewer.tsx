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
      <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2.5 text-xs text-zinc-600">
        No content differences detected.
      </div>
    );
  }

  return (
    <div
      className="min-w-0 overflow-hidden rounded-lg border border-stone-200 bg-white"
      aria-label={label}
    >
      <div className="flex items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-3 py-1.5 text-xs text-zinc-600">
        <span className="font-medium text-zinc-700">{label}</span>
        <span className="flex items-center gap-2 tabular-nums">
          <span className="text-emerald-800">+{addedCount}</span>
          <span className="text-red-800">-{removedCount}</span>
        </span>
      </div>
      <div className="overflow-x-auto">
        <div className="min-w-fit font-mono text-xs leading-5">
          {lines.map((line, idx) => {
            const prefix =
              line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
            const rowClass =
              line.type === "added"
                ? "bg-emerald-50 text-emerald-900"
                : line.type === "removed"
                  ? "bg-red-50 text-red-900"
                  : "bg-white text-zinc-700";
            const gutterClass =
              line.type === "added"
                ? "text-emerald-700"
                : line.type === "removed"
                  ? "text-red-700"
                  : "text-zinc-400";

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
