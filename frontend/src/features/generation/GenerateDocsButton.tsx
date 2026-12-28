import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { ApiError, triggerGeneration } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { ProjectOut } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AlertBanner, Button } from "../../components/ui";
import {
  LinkGitHubModal,
  consumePendingGitHubIntent,
  type PendingGitHubIntent,
} from "../auth";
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
  const { user, refetchUser } = useAuth();
  const [errorInfo, setErrorInfo] = useState<{
    status?: number;
    message: string;
  } | null>(null);
  const [linkModalIntent, setLinkModalIntent] =
    useState<PendingGitHubIntent | null>(null);
  const resumingRef = useRef(false);

  const hasGitHub = user?.linked_providers.includes("github") ?? false;

  const mutation = useMutation({
    mutationFn: () => triggerGeneration(project.id),
    onMutate: () => setErrorInfo(null),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.jobs(project.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.me }),
        queryClient.invalidateQueries({ queryKey: queryKeys.usageAll }),
      ]);
      navigate(`/projects/${project.id}/jobs`);
    },
    onError: async (err) => {
      if (err instanceof ApiError) {
        if (
          err.status === 400 &&
          project.role === "owner" &&
          err.message.toLowerCase().includes("link a github") &&
          user
        ) {
          await refetchUser();
          setLinkModalIntent({
            kind: "generate_only",
            userId: user.id,
            projectId: project.id,
            createdAt: Date.now(),
          });
          return;
        }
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

  useEffect(() => {
    if (!user || project.role !== "owner" || resumingRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("linked") !== "github") return;
    if (!user.linked_providers.includes("github")) return;

    const intent = consumePendingGitHubIntent(user.id, "generate_only");
    params.delete("linked");
    const qs = params.toString();
    window.history.replaceState(
      {},
      "",
      `${window.location.pathname}${qs ? `?${qs}` : ""}`,
    );

    if (!intent || intent.kind !== "generate_only" || intent.projectId !== project.id) {
      return;
    }

    resumingRef.current = true;
    mutation.mutate();
  }, [user, project.role, project.id]);

  if (!canEdit(project.role) || !project.github_repo_url) {
    return null;
  }

  function handleClick() {
    if (project.role === "owner" && !hasGitHub && user) {
      setLinkModalIntent({
        kind: "generate_only",
        userId: user.id,
        projectId: project.id,
        createdAt: Date.now(),
      });
      return;
    }
    mutation.mutate();
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="primary"
        loading={mutation.isPending}
        onClick={handleClick}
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
      {linkModalIntent && linkModalIntent.kind === "generate_only" && (
        <LinkGitHubModal
          open
          projectName={project.name}
          repoUrl={project.github_repo_url}
          defaultBranch={project.default_branch}
          nextPath={`/projects/${project.id}/docs`}
          intent={linkModalIntent}
          actionSummary="Documentation generation will start automatically once your GitHub account is linked."
          onClose={() => setLinkModalIntent(null)}
        />
      )}
    </div>
  );
}
