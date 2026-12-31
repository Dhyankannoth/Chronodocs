import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import { reindexProject } from "../../api/client";
import type { ProjectOut } from "../../api/types";
import { AlertBanner } from "../../components/ui";
import { canEdit } from "../../lib/rbac";

export function ReindexCard({ project }: { project: ProjectOut }) {
  const [accepted, setAccepted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () => reindexProject(project.id),
    onMutate: () => {
      setAccepted(false);
      setErrorMsg(null);
    },
    onSuccess: () => {
      setAccepted(true);
    },
    onError: (err) => {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not start search reindexing.",
      );
    },
  });

  if (!canEdit(project.role)) {
    return null;
  }

  return (
    <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-medium text-white">Search index</h2>
          <span className="shrink-0 font-mono text-xs text-slate-400">
            Embeddings
          </span>
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-400">
          Rebuild semantic search embeddings across all documentation sections
          in this project
        </p>

        {accepted && (
          <AlertBanner
            tone="success"
            onDismiss={() => setAccepted(false)}
            className="mt-4"
          >
            Search reindex queued. Updated results will appear shortly.
          </AlertBanner>
        )}

        {errorMsg && (
          <AlertBanner
            tone="error"
            onDismiss={() => setErrorMsg(null)}
            className="mt-4"
          >
            {errorMsg}
          </AlertBanner>
        )}
      </div>

      <div className="mt-6 border-t border-white/[0.08] pt-4">
        <button
          type="button"
          disabled={mutation.isPending}
          aria-busy={mutation.isPending || undefined}
          onClick={() => mutation.mutate()}
          className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white whitespace-nowrap transition-[background-color,border-color,color,opacity] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {mutation.isPending ? (
            <Loader2
              className="h-4 w-4 animate-spin"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          ) : (
            <RefreshCw
              className="h-4 w-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          )}
          <span>Reindex search</span>
        </button>
      </div>
    </section>
  );
}
