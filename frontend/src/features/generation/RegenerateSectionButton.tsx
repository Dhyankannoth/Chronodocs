import { useEffect, useState } from "react";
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

  useEffect(() => {
    setCreatedUpdate(false);
    setErrorMsg(null);
  }, [section.id]);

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
    <div className="flex w-full flex-col gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        loading={mutation.isPending}
        onClick={() => mutation.mutate()}
        className="h-8 w-full justify-start gap-2.5 rounded-[6px] border-0 bg-transparent px-2.5 text-[13px] font-normal text-[#ededed] transition-colors duration-[150ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-white/[0.06] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-white"
      >
        {!mutation.isPending && (
          <RefreshCw
            className="h-4 w-4 shrink-0 text-[#85858b]"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        )}
        Regenerate
      </Button>

      {createdUpdate && (
        <div
          role="status"
          className="mx-1 inline-flex flex-wrap items-center gap-1.5 rounded-[6px] border border-status-success-border bg-status-success-bg px-2.5 py-1.5 text-xs text-status-success-fg"
        >
          <CheckCircle2
            className="h-3.5 w-3.5 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>Pending update created.</span>
          <Link
            to={`/projects/${project.id}/updates`}
            className="font-medium text-ink-link underline underline-offset-2 hover:opacity-85"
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
