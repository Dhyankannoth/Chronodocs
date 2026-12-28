import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, RefreshCw } from "lucide-react";
import { ApiError, regenerateSection } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { ProjectOut, SectionOut } from "../../api/types";
import { AlertBanner, Button } from "../../components/ui";
import { canEdit } from "../../lib/rbac";

function getRegenErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 402) {
      return `Insufficient tokens: ${err.message}`;
    }
    if (err.status === 403) {
      return "You do not have permission to regenerate this section.";
    }
    if (err.status === 502) {
      return `Provider error: ${err.message}`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : "Could not regenerate section.";
}

export function RegenerateSectionButton({
  project,
  section,
}: {
  project: ProjectOut;
  section: SectionOut;
}) {
  const queryClient = useQueryClient();
  const [createdUpdate, setCreatedUpdate] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () => regenerateSection(project.id, section.id),
    onMutate: () => {
      setCreatedUpdate(false);
      setErrorMsg(null);
    },
    onSuccess: async () => {
      setCreatedUpdate(true);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.pendingUpdatesAll(project.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.me }),
        queryClient.invalidateQueries({ queryKey: queryKeys.usageAll }),
      ]);
    },
    onError: (err) => {
      setErrorMsg(getRegenErrorMessage(err));
    },
  });

  if (!canEdit(project.role) || !project.github_repo_url) {
    return null;
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="secondary"
        size="sm"
        loading={mutation.isPending}
        onClick={() => mutation.mutate()}
      >
        {!mutation.isPending && (
          <RefreshCw
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        )}
        Regenerate
      </Button>

      {createdUpdate && (
        <div
          role="status"
          className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs text-emerald-900"
        >
          <CheckCircle2
            className="h-3.5 w-3.5 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>Pending update created.</span>
          <Link
            to={`/projects/${project.id}/updates`}
            className="font-medium text-teal-800 underline underline-offset-2 hover:text-teal-900"
          >
            Review update
          </Link>
        </div>
      )}

      {errorMsg && (
        <AlertBanner
          tone="error"
          onDismiss={() => setErrorMsg(null)}
          className="max-w-sm text-xs"
        >
          {errorMsg}
        </AlertBanner>
      )}
    </div>
  );
}
