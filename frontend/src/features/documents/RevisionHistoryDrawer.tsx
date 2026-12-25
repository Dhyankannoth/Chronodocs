import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { diffLines } from "diff";
import { RotateCcw, X } from "lucide-react";
import { ApiError, listRevisions, restoreRevision } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { RevisionOut, RevisionSource, SectionOut } from "../../api/types";
import { AlertBanner, Badge, Button, Spinner } from "../../components/ui";
import { formatDateTime, formatShortSha } from "../../lib/rbac";

const sourceTone: Record<RevisionSource, "neutral" | "teal"> = {
  manual: "neutral",
  auto: "teal",
  import: "neutral",
};

const sourceLabel: Record<RevisionSource, string> = {
  manual: "Manual",
  auto: "Auto",
  import: "Import",
};

function RevisionDiffView({
  oldContent,
  newContent,
}: {
  oldContent: string;
  newContent: string;
}) {
  const changes = diffLines(newContent, oldContent);

  return (
    <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white font-mono text-xs leading-relaxed">
      {changes.map((part, idx) => {
        const lines = part.value.replace(/\n$/, "").split("\n");
        const bgClass = part.added
          ? "bg-emerald-50 text-emerald-900"
          : part.removed
            ? "bg-red-50 text-red-900"
            : "bg-white text-zinc-700";
        const prefix = part.added ? "+" : part.removed ? "-" : " ";

        return lines.map((line, lineIdx) => (
          <div
            key={`${idx}-${lineIdx}`}
            className={`whitespace-pre-wrap break-words px-3 py-0.5 ${bgClass}`}
          >
            <span className="mr-2 inline-block w-3 select-none opacity-60">
              {prefix}
            </span>
            {line || " "}
          </div>
        ));
      })}
    </div>
  );
}

export interface RevisionHistoryDrawerProps {
  open: boolean;
  projectId: string;
  docId: string;
  section: SectionOut | null;
  canRestore: boolean;
  onClose: () => void;
  onRestored?: (section: SectionOut) => void;
}

export function RevisionHistoryDrawer({
  open,
  projectId,
  docId,
  section,
  canRestore,
  onClose,
  onRestored,
}: RevisionHistoryDrawerProps) {
  const queryClient = useQueryClient();
  const [diffRevisionIds, setDiffRevisionIds] = useState<Record<string, boolean>>({});
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  useEffect(() => {
    setDiffRevisionIds({});
    setFeedback(null);
  }, [section?.id, open]);

  const revisionsQuery = useQuery({
    queryKey: section
      ? queryKeys.revisions(projectId, section.id)
      : ["projects", projectId, "sections", "none", "revisions"],
    queryFn: () => listRevisions(projectId, section!.id),
    enabled: open && Boolean(section),
  });

  const restoreMutation = useMutation({
    mutationFn: (rev: RevisionOut) =>
      restoreRevision(projectId, section!.id, rev.id),
    onMutate: (rev) => {
      setRestoringId(rev.id);
      setFeedback(null);
    },
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.document(projectId, docId),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.revisions(projectId, updated.id),
      });
      setFeedback({
        tone: "success",
        message: `Restored section to version v${updated.version}.`,
      });
      onRestored?.(updated);
    },
    onError: (err) => {
      setFeedback({
        tone: "error",
        message:
          err instanceof ApiError ? err.message : "Could not restore revision.",
      });
    },
    onSettled: () => {
      setRestoringId(null);
    },
  });

  if (!open || !section) return null;

  const revisions = revisionsQuery.data
    ? [...revisionsQuery.data].sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      )
    : [];

  function toggleDiff(revisionId: string) {
    setDiffRevisionIds((prev) => ({
      ...prev,
      [revisionId]: !prev[revisionId],
    }));
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-zinc-900/35"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Revision history for ${section.heading}`}
        className="flex h-full w-full flex-col border-l border-stone-200 bg-white sm:max-w-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-stone-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-zinc-900">
              Revision history
            </h2>
            <p className="mt-0.5 truncate text-xs text-zinc-600">
              {section.heading}{" "}
              <span className="text-zinc-400">·</span>{" "}
              <span className="tabular-nums">current v{section.version}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close revision history"
            className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-stone-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {feedback && (
            <AlertBanner
              tone={feedback.tone}
              className="mb-4"
              onDismiss={() => setFeedback(null)}
            >
              {feedback.message}
            </AlertBanner>
          )}

          {revisionsQuery.isLoading ? (
            <Spinner label="Loading revisions" />
          ) : revisionsQuery.isError ? (
            <AlertBanner tone="error" title="Could not load revisions">
              {revisionsQuery.error.message}
            </AlertBanner>
          ) : revisions.length === 0 ? (
            <p className="rounded-lg border border-dashed border-stone-300 bg-stone-50/50 px-4 py-8 text-center text-sm text-zinc-600">
              No revisions recorded yet for this section.
            </p>
          ) : (
            <div className="space-y-4">
              {revisions.map((rev) => {
                const showDiff = Boolean(diffRevisionIds[rev.id]);
                const isSameAsCurrent = rev.content === section.content;

                return (
                  <div
                    key={rev.id}
                    className="rounded-xl border border-stone-200 bg-stone-50/40 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={sourceTone[rev.source]}>
                          {sourceLabel[rev.source]}
                        </Badge>
                        <span className="text-xs text-zinc-600 tabular-nums">
                          {formatDateTime(rev.created_at)}
                        </span>
                        {rev.commit_sha && (
                          <span className="rounded border border-stone-200 bg-white px-1.5 py-0.5 font-mono text-xs text-zinc-700">
                            {formatShortSha(rev.commit_sha)}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => toggleDiff(rev.id)}
                        >
                          {showDiff ? "Hide diff" : "Diff"}
                        </Button>
                        {canRestore && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            loading={
                              restoreMutation.isPending && restoringId === rev.id
                            }
                            onClick={() => restoreMutation.mutate(rev)}
                          >
                            <RotateCcw
                              className="h-3.5 w-3.5"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                            Restore
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="mt-3">
                      {showDiff ? (
                        isSameAsCurrent ? (
                          <p className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs text-zinc-500">
                            Identical to the current section content.
                          </p>
                        ) : (
                          <RevisionDiffView
                            oldContent={rev.content}
                            newContent={section.content}
                          />
                        )
                      ) : (
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-stone-200 bg-white p-3 font-mono text-xs leading-relaxed text-zinc-800">
                          {rev.content || "(empty)"}
                        </pre>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
