import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { ApiError, triggerGeneration } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { ProjectOut } from "../../api/types";
import { AlertBanner, Button } from "../../components/ui";
import { canEdit } from "../../lib/rbac";

function getGenerationErrorTitle(status: number | undefined): string {
  switch (status) {
    case 402:
      return "Insufficient tokens";
    case 409:
      return "Generation already in progress or docs exist";
    case 400:
      return "Cannot start generation";
    case 502:
      return "Documentation provider error";
    default:
      return "Could not start generation";
  }
}

export function GenerateDocsButton({ project }: { project: ProjectOut }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [errorInfo, setErrorInfo] = useState<{
    status?: number;
    message: string;
  } | null>(null);

  const mutation = useMutation({
    mutationFn: () => triggerGeneration(project.id),
    onMutate: () => setErrorInfo(null),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.jobs(project.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.me }),
      ]);
      navigate(`/projects/${project.id}/jobs`);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrorInfo({ status: err.status, message: err.message });
      } else {
        setErrorInfo({
          message:
            err instanceof Error
              ? err.message
              : "Could not trigger documentation generation.",
        });
      }
    },
  });

  if (!canEdit(project.role) || !project.github_repo_url) {
    return null;
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="primary"
        loading={mutation.isPending}
        onClick={() => mutation.mutate()}
      >
        <Sparkles className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        Generate docs
      </Button>
      {errorInfo && (
        <AlertBanner
          tone="error"
          title={getGenerationErrorTitle(errorInfo.status)}
          onDismiss={() => setErrorInfo(null)}
          className="w-full max-w-md text-left"
        >
          {errorInfo.message}
        </AlertBanner>
      )}
    </div>
  );
}
