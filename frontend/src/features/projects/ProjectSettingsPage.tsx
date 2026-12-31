import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  Loader2,
  Lock,
  LogOut,
  Trash2,
  UserMinus,
} from "lucide-react";
import {
  ApiError,
  deleteProject,
  importDocumentsFromGitHub,
  inspectRepo,
  listCollaborators,
  listDocuments,
  removeCollaborator,
  transferOwnership,
  triggerGeneration,
  updateCollaboratorRole,
  updateProject,
} from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type {
  CollaboratorOut,
  ProjectOut,
  ProjectUpdate,
  RepoInspectOut,
} from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import {
  LinkGitHubModal,
  RepoDocsConfirmStep,
  consumePendingGitHubIntent,
  isValidGitHubRepoUrl,
  normalizeGitHubRepoUrl,
  type PendingGitHubIntent,
} from "../auth";
import {
  canAdminProject,
  canEdit,
  canLeaveProject,
  formatRelativeDate,
  formatShortSha,
  getInitials,
} from "../../lib/rbac";
import {
  AlertBanner,
  Button,
  Modal,
  Spinner,
} from "../../components/ui";

const BENTO_INPUT =
  "mt-2 h-9 w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 text-sm text-white placeholder:text-slate-500 transition-[border-color,background-color] duration-[150ms] ease-signature hover:border-white/[0.22] focus:border-sky-400/50 focus:outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

const BENTO_BTN_PRIMARY =
  "inline-flex h-9 items-center justify-center gap-2 rounded-xl bg-white px-4 text-xs font-medium text-slate-950 whitespace-nowrap transition-[background-color,opacity] duration-[150ms] ease-signature hover:bg-slate-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45";

const BENTO_BTN_SECONDARY =
  "inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-medium text-white whitespace-nowrap transition-[background-color,border-color,color,opacity] duration-[150ms] ease-signature hover:border-white/25 hover:bg-white/[0.12] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45";

const BENTO_BTN_DANGER =
  "inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/15 px-4 text-xs font-medium text-rose-200 whitespace-nowrap transition-[background-color,border-color,color,opacity] duration-[150ms] ease-signature hover:border-rose-400/45 hover:bg-rose-500/25 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45";

function formatProjectError(err: unknown, context: string): string {
  if (err instanceof ApiError) {
    if (err.status === 400) return err.message || `Invalid request while ${context}.`;
    if (err.status === 402) return err.message || `Insufficient token balance while ${context}.`;
    if (err.status === 403) return err.message || `You do not have permission for this action.`;
    if (err.status === 409) return err.message || `Conflict while ${context}.`;
    if (err.status === 429) return err.message || `Rate limit reached while ${context}.`;
    if (err.status === 502) return err.message || `Upstream service error while ${context}.`;
    return err.message;
  }
  return err instanceof Error ? err.message : `Failed while ${context}.`;
}

export function ProjectSettingsPage({
  webhookPanel,
  reindexPanel,
}: {
  webhookPanel?: (project: ProjectOut) => ReactNode;
  reindexPanel?: (project: ProjectOut) => ReactNode;
}) {
  const { project } = useOutletContext<{ project: ProjectOut }>();
  const { user, refetchUser } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const isOwner = canAdminProject(project.role);
  const canEditProject = canEdit(project.role);
  const canLeave = canLeaveProject(project.role);
  const hasGitHub = user?.linked_providers.includes("github") ?? false;

  const [name, setName] = useState(project.name);
  const [repoUrl, setRepoUrl] = useState(project.github_repo_url ?? "");
  const [defaultBranch, setDefaultBranch] = useState(project.default_branch);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [linkModalIntent, setLinkModalIntent] = useState<PendingGitHubIntent | null>(null);
  const [inspection, setInspection] = useState<RepoInspectOut | null>(null);
  const [pendingAttachPayload, setPendingAttachPayload] = useState<{
    name: string;
    github_repo_url: string;
    default_branch: string;
  } | null>(null);
  const [generateDocsChecked, setGenerateDocsChecked] = useState(true);
  const [isInspectingRepo, setIsInspectingRepo] = useState(false);
  const [isFinalizingAttach, setIsFinalizingAttach] = useState(false);
  const [attachModalError, setAttachModalError] = useState<string | null>(null);
  const resumingRef = useRef(false);

  useEffect(() => {
    setName(project.name);
    setRepoUrl(project.github_repo_url ?? "");
    setDefaultBranch(project.default_branch);
    setSaveSuccess(null);
    setSaveError(null);
  }, [project.id, project.name, project.github_repo_url, project.default_branch]);

  const [collabError, setCollabError] = useState<string | null>(null);
  const [collabSuccess, setCollabSuccess] = useState<string | null>(null);
  const [memberToRemove, setMemberToRemove] = useState<CollaboratorOut | null>(null);
  const [memberToPromote, setMemberToPromote] = useState<CollaboratorOut | null>(null);
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const documentsQuery = useQuery({
    queryKey: queryKeys.documents(project.id),
    queryFn: () => listDocuments(project.id),
  });
  const hasDocuments = (documentsQuery.data?.length ?? 0) > 0;

  const collaboratorsQuery = useQuery({
    queryKey: queryKeys.collaborators(project.id),
    queryFn: () => listCollaborators(project.id),
  });

  const updateProjectMutation = useMutation({
    mutationFn: (payload: ProjectUpdate) => updateProject(project.id, payload),
    onSuccess: async () => {
      setSaveError(null);
      setSaveSuccess("Project settings saved.");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects }),
      ]);
    },
    onError: (err) => {
      setSaveSuccess(null);
      setSaveError(formatProjectError(err, "saving project settings"));
    },
  });

  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: "editor" | "viewer" }) =>
      updateCollaboratorRole(project.id, userId, { role }),
    onSuccess: async (updated) => {
      setCollabError(null);
      setCollabSuccess(`Updated ${updated.name} to ${updated.role}.`);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.collaborators(project.id),
      });
    },
    onError: (err) => {
      setCollabSuccess(null);
      setCollabError(formatProjectError(err, "updating collaborator role"));
    },
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => removeCollaborator(project.id, userId),
    onSuccess: async (_, removedUserId) => {
      const leavingSelf = user && removedUserId === user.id;
      setMemberToRemove(null);
      setLeaveModalOpen(false);
      if (leavingSelf) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.projects });
        navigate("/projects");
        return;
      }
      setCollabError(null);
      setCollabSuccess("Collaborator removed from project.");
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.collaborators(project.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) }),
      ]);
    },
    onError: (err) => {
      setCollabSuccess(null);
      setCollabError(formatProjectError(err, "removing collaborator"));
      setMemberToRemove(null);
      setLeaveModalOpen(false);
    },
  });

  const transferMutation = useMutation({
    mutationFn: (newOwnerId: string) =>
      transferOwnership(project.id, { new_owner_id: newOwnerId }),
    onSuccess: async (newOwner) => {
      setMemberToPromote(null);
      setCollabError(null);
      setCollabSuccess(`Ownership transferred to ${newOwner.name}.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.collaborators(project.id),
        }),
      ]);
    },
    onError: (err) => {
      setCollabSuccess(null);
      setCollabError(formatProjectError(err, "transferring ownership"));
      setMemberToPromote(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteProject(project.id),
    onSuccess: async () => {
      setDeleteModalOpen(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      navigate("/projects");
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 429) {
        setDeleteError(
          err.message && !err.message.startsWith("Request failed")
            ? err.message
            : "Monthly deletion limit reached (maximum 2 project deletions per month).",
        );
      } else {
        setDeleteError(formatProjectError(err, "deleting project"));
      }
    },
  });

  async function finalizeAttachRepo(
    payload: { name: string; github_repo_url: string; default_branch: string },
    mode: "generate" | "import",
  ) {
    setIsFinalizingAttach(true);
    setAttachModalError(null);
    setSaveError(null);
    let updated = false;
    try {
      await updateProject(project.id, payload);
      updated = true;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects }),
      ]);

      if (mode === "generate") {
        await triggerGeneration(project.id);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.jobs(project.id) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.me }),
          queryClient.invalidateQueries({ queryKey: queryKeys.usageAll }),
        ]);
        setInspection(null);
        setPendingAttachPayload(null);
        navigate(`/projects/${project.id}/jobs`);
      } else {
        await importDocumentsFromGitHub(project.id);
        await queryClient.invalidateQueries({ queryKey: queryKeys.documents(project.id) });
        setInspection(null);
        setPendingAttachPayload(null);
        navigate(`/projects/${project.id}/docs`);
      }
    } catch (err) {
      const msg = formatProjectError(
        err,
        updated ? "setting up repository documentation" : "attaching repository",
      );
      if (inspection) {
        setAttachModalError(msg);
      } else {
        setSaveError(
          updated
            ? `Repository attached, but documentation setup failed: ${msg}`
            : msg,
        );
      }
    } finally {
      setIsFinalizingAttach(false);
    }
  }

  async function inspectAndAttach(payload: {
    name: string;
    github_repo_url: string;
    default_branch: string;
  }) {
    setIsInspectingRepo(true);
    setSaveError(null);
    setSaveSuccess(null);
    setAttachModalError(null);
    try {
      const result = await inspectRepo({
        github_repo_url: payload.github_repo_url,
        default_branch: payload.default_branch,
      });
      if (result.has_existing_docs) {
        setPendingAttachPayload(payload);
        setInspection(result);
        setGenerateDocsChecked(true);
        return;
      }
      await finalizeAttachRepo(payload, "generate");
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 400 &&
        err.message.toLowerCase().includes("link a github")
      ) {
        await refetchUser();
        if (user) {
          setLinkModalIntent({
            kind: "attach_repo",
            userId: user.id,
            projectId: project.id,
            createdAt: Date.now(),
            ...payload,
          });
          return;
        }
      }
      setSaveError(formatProjectError(err, "inspecting repository"));
    } finally {
      setIsInspectingRepo(false);
    }
  }

  useEffect(() => {
    if (!user || !isOwner || resumingRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("linked") !== "github") return;
    if (!user.linked_providers.includes("github")) return;

    const intent = consumePendingGitHubIntent(user.id, "attach_repo");
    params.delete("linked");
    const qs = params.toString();
    window.history.replaceState(
      {},
      "",
      `${window.location.pathname}${qs ? `?${qs}` : ""}`,
    );

    if (!intent || intent.kind !== "attach_repo" || intent.projectId !== project.id) {
      return;
    }

    resumingRef.current = true;
    setName(intent.name);
    setRepoUrl(intent.github_repo_url);
    setDefaultBranch(intent.default_branch);

    void inspectAndAttach({
      name: intent.name,
      github_repo_url: intent.github_repo_url,
      default_branch: intent.default_branch,
    }).finally(() => {
      resumingRef.current = false;
    });
  }, [user, isOwner, project.id]);

  function handleSaveGeneral(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setSaveSuccess(null);
      setSaveError("Project name is required.");
      return;
    }
    const trimmedBranch = defaultBranch.trim() || "main";
    setSaveSuccess(null);
    setSaveError(null);

    if (hasDocuments) {
      updateProjectMutation.mutate({
        name: trimmedName,
        default_branch: trimmedBranch,
      });
      return;
    }

    const trimmedRepo = repoUrl.trim();
    const normalizedRepo = trimmedRepo ? normalizeGitHubRepoUrl(trimmedRepo) : null;
    const repoChanged = normalizedRepo !== project.github_repo_url;

    if (!repoChanged || normalizedRepo === null) {
      updateProjectMutation.mutate({
        name: trimmedName,
        github_repo_url: normalizedRepo,
        default_branch: trimmedBranch,
      });
      return;
    }

    if (!isValidGitHubRepoUrl(trimmedRepo)) {
      setSaveError(
        "GitHub repository URL must look like https://github.com/<owner>/<repo>.",
      );
      return;
    }

    const payload = {
      name: trimmedName,
      github_repo_url: normalizedRepo,
      default_branch: trimmedBranch,
    };

    if (!hasGitHub && user) {
      setLinkModalIntent({
        kind: "attach_repo",
        userId: user.id,
        projectId: project.id,
        createdAt: Date.now(),
        ...payload,
      });
      return;
    }

    void inspectAndAttach(payload);
  }

  const collaborators = collaboratorsQuery.data ?? [];
  const generalBusy =
    updateProjectMutation.isPending || isInspectingRepo || isFinalizingAttach;
  const webhookContent = isOwner ? webhookPanel?.(project) : null;
  const reindexContent = canEditProject ? reindexPanel?.(project) : null;
  const pairWebhookInTopRow = Boolean(webhookContent);
  const pairReindexInTopRow = !pairWebhookInTopRow && Boolean(reindexContent);
  const showBottomReindex = pairWebhookInTopRow && Boolean(reindexContent);

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-4 border-b border-hairline pb-8 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[36px] leading-[1.1] font-medium tracking-[-0.04em] text-ink-display">
            Project settings
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Configure repository connection, collaborators, and synchronization for{" "}
            <span className="font-medium text-white">{project.name}</span>
          </p>
        </div>
        <span className="shrink-0 self-start font-mono text-xs text-slate-400 sm:self-auto">
          {project.role}
        </span>
      </div>

      <div className="mt-8 space-y-6">
        {/* Row 1: General + Webhook (owner) or Reindex (editor) */}
        <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
          <div
            className={`min-w-0 ${
              pairWebhookInTopRow
                ? "lg:col-span-6"
                : pairReindexInTopRow
                  ? "lg:col-span-7"
                  : "lg:col-span-12"
            }`}
          >
            <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between p-6">
              <div className="border-b border-white/[0.08] pb-4">
                <h2 className="text-base font-medium text-white">General</h2>
                <p className="mt-1 text-xs text-slate-400">
                  {isOwner
                    ? "Update the project name, repository URL, or default branch"
                    : "Project details can only be modified by the project owner"}
                </p>
              </div>

              {isOwner ? (
                <form
                  onSubmit={handleSaveGeneral}
                  className="mt-6 flex flex-1 flex-col justify-between space-y-5"
                >
                  <div className="space-y-5">
                    {saveError && (
                      <AlertBanner
                        tone="error"
                        onDismiss={() => setSaveError(null)}
                      >
                        {saveError}
                      </AlertBanner>
                    )}
                    {saveSuccess && (
                      <AlertBanner
                        tone="success"
                        onDismiss={() => setSaveSuccess(null)}
                      >
                        {saveSuccess}
                      </AlertBanner>
                    )}

                    <div>
                      <label
                        htmlFor="project-name"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Project name
                      </label>
                      <input
                        id="project-name"
                        type="text"
                        required
                        disabled={generalBusy}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className={BENTO_INPUT}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="project-repo-url"
                        className="block text-xs font-medium text-slate-300"
                      >
                        GitHub repository URL
                      </label>
                      <input
                        id="project-repo-url"
                        type="url"
                        disabled={generalBusy || hasDocuments}
                        value={repoUrl}
                        onChange={(e) => setRepoUrl(e.target.value)}
                        placeholder="https://github.com/org/repo"
                        className={`${BENTO_INPUT} font-mono text-xs`}
                      />
                      {hasDocuments && (
                        <p className="mt-2 inline-flex items-center gap-2 text-xs text-slate-400">
                          <Lock
                            className="h-4 w-4 shrink-0 text-slate-400"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span>
                            Repository URL cannot be attached or changed once documents exist in this project
                          </span>
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="project-default-branch"
                        className="block text-xs font-medium text-slate-300"
                      >
                        Default branch
                      </label>
                      <input
                        id="project-default-branch"
                        type="text"
                        disabled={generalBusy}
                        value={defaultBranch}
                        onChange={(e) => setDefaultBranch(e.target.value)}
                        className={`${BENTO_INPUT} font-mono text-xs sm:max-w-xs`}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end border-t border-white/[0.08] pt-4">
                    <button
                      type="submit"
                      disabled={generalBusy}
                      aria-busy={generalBusy || undefined}
                      className={BENTO_BTN_PRIMARY}
                    >
                      {generalBusy && (
                        <Loader2
                          className="h-4 w-4 animate-spin"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      )}
                      <span>Save changes</span>
                    </button>
                  </div>
                </form>
              ) : (
                <dl className="mt-4 divide-y divide-white/[0.08] text-sm">
                  <div className="flex flex-col gap-1 py-4 first:pt-2 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="text-xs text-slate-400">Project name</dt>
                    <dd className="text-white">{project.name}</dd>
                  </div>
                  <div className="flex flex-col gap-1 py-4 first:pt-2 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="text-xs text-slate-400">Repository URL</dt>
                    <dd className="font-mono text-xs text-slate-200">
                      {project.github_repo_url ?? "Markdown only"}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 py-4 first:pt-2 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="text-xs text-slate-400">Default branch</dt>
                    <dd className="font-mono text-xs text-slate-200">
                      {project.default_branch}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 py-4 first:pt-2 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                    <dt className="text-xs text-slate-400">Last synced commit</dt>
                    <dd className="font-mono text-xs text-slate-200 tabular-nums">
                      {formatShortSha(project.last_synced_commit_sha)}
                    </dd>
                  </div>
                </dl>
              )}
            </section>
          </div>

          {pairWebhookInTopRow && (
            <div className="min-w-0 lg:col-span-6">{webhookContent}</div>
          )}
          {pairReindexInTopRow && (
            <div className="min-w-0 lg:col-span-5">{reindexContent}</div>
          )}
        </div>

        {/* Row 2: Collaborators */}
        <section className="usage-bento-card min-w-0 overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-white/[0.08] px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-3">
                <h2 className="text-base font-medium text-white">
                  Collaborators
                </h2>
                {!collaboratorsQuery.isLoading && (
                  <span className="font-mono text-xs text-slate-400 tabular-nums">
                    {collaborators.length}{" "}
                    {collaborators.length === 1 ? "member" : "members"}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Manage who can view, edit, or administer this project
              </p>
            </div>

            {canLeave && user && (
              <button
                type="button"
                onClick={() => setLeaveModalOpen(true)}
                className={BENTO_BTN_SECONDARY}
              >
                <LogOut
                  className="h-4 w-4"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>Leave project</span>
              </button>
            )}
          </div>

          {(collabError || collabSuccess) && (
            <div className="px-6 pt-4">
              {collabError && (
                <AlertBanner
                  tone="error"
                  onDismiss={() => setCollabError(null)}
                >
                  {collabError}
                </AlertBanner>
              )}
              {collabSuccess && (
                <AlertBanner
                  tone="success"
                  onDismiss={() => setCollabSuccess(null)}
                >
                  {collabSuccess}
                </AlertBanner>
              )}
            </div>
          )}

          {collaboratorsQuery.isLoading ? (
            <div className="p-6">
              <Spinner label="Loading collaborators" />
            </div>
          ) : collaboratorsQuery.isError ? (
            <div className="p-6">
              <AlertBanner tone="error">
                {collaboratorsQuery.error.message}
              </AlertBanner>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-white/[0.08] bg-white/[0.03] text-xs font-medium text-slate-400">
                    <th className="px-6 py-3 font-medium">Member</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Joined</th>
                    {isOwner && (
                      <th className="px-6 py-3 text-right font-medium">
                        Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.08]">
                  {collaborators.map((member) => {
                    const isMemberOwner = member.role === "owner";
                    return (
                      <tr
                        key={member.user_id}
                        className="transition-colors duration-[150ms] hover:bg-white/[0.03]"
                      >
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-3">
                            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] text-xs font-medium text-white">
                              {getInitials(member.name)}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-white">
                                {member.name}
                              </p>
                              <p className="truncate text-xs text-slate-400">
                                {member.email}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          {isOwner && !isMemberOwner ? (
                            <select
                              aria-label={`Role for ${member.name}`}
                              value={member.role}
                              disabled={roleMutation.isPending}
                              onChange={(e) =>
                                roleMutation.mutate({
                                  userId: member.user_id,
                                  role: e.target.value as "editor" | "viewer",
                                })
                              }
                              className="h-8 rounded-xl border border-white/[0.12] bg-black/40 px-2.5 text-xs font-medium text-white transition-[border-color] duration-[150ms] hover:border-white/[0.22] focus:border-sky-400/50 focus:outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 disabled:opacity-50"
                            >
                              <option
                                value="editor"
                                className="bg-[#0b1324] text-white"
                              >
                                editor
                              </option>
                              <option
                                value="viewer"
                                className="bg-[#0b1324] text-white"
                              >
                                viewer
                              </option>
                            </select>
                          ) : (
                            <span
                              className={`font-mono text-xs ${
                                isMemberOwner
                                  ? "text-sky-300"
                                  : "text-slate-300"
                              }`}
                            >
                              {member.role}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-4 text-xs text-slate-400 tabular-nums">
                          {formatRelativeDate(member.joined_at)}
                        </td>
                        {isOwner && (
                          <td className="px-6 py-4">
                            {!isMemberOwner && (
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  aria-label={`Transfer ownership to ${member.name}`}
                                  onClick={() => setMemberToPromote(member)}
                                  className="inline-flex h-8 items-center gap-2 rounded-xl px-3 text-xs font-medium text-slate-300 transition-colors duration-[150ms] hover:bg-white/[0.08] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                                >
                                  <ArrowRightLeft
                                    className="h-4 w-4"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span>Transfer ownership</span>
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Remove ${member.name}`}
                                  onClick={() => setMemberToRemove(member)}
                                  className="inline-flex h-8 items-center gap-2 rounded-xl px-3 text-xs font-medium text-rose-300 transition-colors duration-[150ms] hover:bg-rose-500/15 hover:text-rose-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                                >
                                  <UserMinus
                                    className="h-4 w-4"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span>Remove</span>
                                </button>
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Row 3: Search index + Danger zone */}
        {(showBottomReindex || isOwner) && (
          <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
            {showBottomReindex && (
              <div className="min-w-0 lg:col-span-6">{reindexContent}</div>
            )}

            {isOwner && (
              <div
                className={`min-w-0 ${
                  showBottomReindex ? "lg:col-span-6" : "lg:col-span-12"
                }`}
              >
                <section className="usage-bento-card flex h-full min-w-0 flex-col justify-between border-rose-500/25 p-6">
                  <div>
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="text-base font-medium text-white">
                        Danger zone
                      </h2>
                      <span className="shrink-0 font-mono text-xs text-rose-300">
                        Destructive
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-5 text-slate-400">
                      Permanently delete this project, its documents, and
                      pending updates. Accounts are limited to 2 project
                      deletions per month.
                    </p>
                  </div>

                  <div className="mt-6 border-t border-white/[0.08] pt-4">
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteModalOpen(true);
                      }}
                      className={BENTO_BTN_DANGER}
                    >
                      <Trash2
                        className="h-4 w-4"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>Delete project</span>
                    </button>
                  </div>
                </section>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Repo docs confirmation modal */}
      <Modal
        open={Boolean(inspection && pendingAttachPayload)}
        title="Existing documentation found"
        description="Choose whether to generate fresh AI documentation or import the repository's Markdown files."
        onClose={() => {
          if (!isFinalizingAttach) {
            setInspection(null);
            setPendingAttachPayload(null);
            setAttachModalError(null);
          }
        }}
      >
        {inspection && pendingAttachPayload && (
          <RepoDocsConfirmStep
            inspection={inspection}
            actionPrefix="Attach"
            generateDocs={generateDocsChecked}
            onGenerateDocsChange={setGenerateDocsChecked}
            isSubmitting={isFinalizingAttach}
            error={attachModalError}
            onBack={() => {
              if (!isFinalizingAttach) {
                setInspection(null);
                setPendingAttachPayload(null);
                setAttachModalError(null);
              }
            }}
            onConfirm={() => {
              void finalizeAttachRepo(
                pendingAttachPayload,
                generateDocsChecked ? "generate" : "import",
              );
            }}
          />
        )}
      </Modal>

      {/* Link GitHub modal */}
      {linkModalIntent && linkModalIntent.kind === "attach_repo" && (
        <LinkGitHubModal
          open
          projectName={linkModalIntent.name}
          repoUrl={linkModalIntent.github_repo_url}
          defaultBranch={linkModalIntent.default_branch}
          nextPath={`/projects/${project.id}/settings`}
          intent={linkModalIntent}
          onClose={() => setLinkModalIntent(null)}
        />
      )}

      {/* Remove collaborator modal */}
      <Modal
        open={Boolean(memberToRemove)}
        title="Remove collaborator"
        description={
          memberToRemove
            ? `Remove ${memberToRemove.name} (${memberToRemove.email}) from ${project.name}?`
            : undefined
        }
        onClose={() => {
          if (!removeMutation.isPending) setMemberToRemove(null);
        }}
      >
        <p className="text-[13px] text-ink-secondary">
          They will immediately lose access to this project and its documentation.
        </p>
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
          <Button
            variant="secondary"
            disabled={removeMutation.isPending}
            onClick={() => setMemberToRemove(null)}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={removeMutation.isPending}
            onClick={() => {
              if (memberToRemove) removeMutation.mutate(memberToRemove.user_id);
            }}
          >
            Confirm remove
          </Button>
        </div>
      </Modal>

      {/* Transfer ownership modal */}
      <Modal
        open={Boolean(memberToPromote)}
        title="Transfer ownership"
        description={
          memberToPromote
            ? `Transfer ownership of ${project.name} to ${memberToPromote.name}?`
            : undefined
        }
        onClose={() => {
          if (!transferMutation.isPending) setMemberToPromote(null);
        }}
      >
        <p className="text-[13px] text-ink-secondary">
          {memberToPromote?.name} will become the project owner and gain full administrative permissions, including deleting the project and rotating webhook secrets. Your role will change to editor.
        </p>
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
          <Button
            variant="secondary"
            disabled={transferMutation.isPending}
            onClick={() => setMemberToPromote(null)}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={transferMutation.isPending}
            onClick={() => {
              if (memberToPromote) transferMutation.mutate(memberToPromote.user_id);
            }}
          >
            Confirm transfer
          </Button>
        </div>
      </Modal>

      {/* Leave project modal */}
      <Modal
        open={leaveModalOpen}
        title="Leave project"
        description={`Leave ${project.name}?`}
        onClose={() => {
          if (!removeMutation.isPending) setLeaveModalOpen(false);
        }}
      >
        <p className="text-[13px] text-ink-secondary">
          You will lose access to this project until the owner adds you again.
        </p>
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
          <Button
            variant="secondary"
            disabled={removeMutation.isPending}
            onClick={() => setLeaveModalOpen(false)}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={removeMutation.isPending}
            onClick={() => {
              if (user) removeMutation.mutate(user.id);
            }}
          >
            Confirm leave
          </Button>
        </div>
      </Modal>

      {/* Delete project modal */}
      <Modal
        open={deleteModalOpen}
        title="Delete project"
        description={`Permanently delete ${project.name}?`}
        onClose={() => {
          if (!deleteMutation.isPending) {
            setDeleteModalOpen(false);
            setDeleteError(null);
          }
        }}
      >
        {deleteError && (
          <AlertBanner tone="error" className="mb-4">
            {deleteError}
          </AlertBanner>
        )}
        <p className="text-[13px] text-ink-secondary">
          This action cannot be undone. All documents, sections, revisions, and pending updates for this project will be removed.
        </p>
        <div className="mt-5 flex items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
          <Button
            variant="secondary"
            disabled={deleteMutation.isPending}
            onClick={() => {
              setDeleteModalOpen(false);
              setDeleteError(null);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={deleteMutation.isPending}
            onClick={() => deleteMutation.mutate()}
          >
            Confirm delete
          </Button>
        </div>
      </Modal>
    </div>
  );
}
