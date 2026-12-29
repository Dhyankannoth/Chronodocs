import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { reindexProject } from "../../api/client";
import type { ProjectOut } from "../../api/types";
import { AlertBanner, Button, DS_CARD } from "../../components/ui";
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
    <section className={`${DS_CARD} p-5`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
            Search index
          </h2>
          <p className="mt-1 text-[13px] text-ink-secondary">
            Rebuild semantic search embeddings across all documentation sections
            in this project.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={mutation.isPending}
          onClick={() => mutation.mutate()}
          className="shrink-0"
        >
          {!mutation.isPending && (
            <RefreshCw
              className="h-3.5 w-3.5"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          )}
          Reindex search
        </Button>
      </div>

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
    </section>
  );
}
