import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  Lock,
  LogOut,
  ShieldAlert,
  Trash2,
  UserMinus,
  Users,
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
  Badge,
  Button,
  DS_CARD,
  DS_INPUT,
  DS_SELECT,
  Modal,
  Spinner,
} from "../../components/ui";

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

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 md:px-10">
      <div className="border-b border-hairline pb-5">
        <p className="text-[11px] font-normal uppercase tracking-[0.22em] text-ink-muted">
          Configuration
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
          <h1 className="text-[32px] leading-[1.1] font-medium tracking-[-0.045em] text-ink-display">
            Project settings
          </h1>
          <Badge tone={isOwner ? "green" : "neutral"}>{project.role}</Badge>
        </div>
        <p className="mt-1 text-[13px] text-ink-secondary">
          Configure repository connection, collaborators, and synchronization for{" "}
          <span className="font-medium text-ink-display">{project.name}</span>.
        </p>
      </div>

      <div className="mt-8 space-y-6">
        {/* General Settings */}
        <section className={DS_CARD}>
          <div className="border-b border-hairline-subtle px-5 py-4">
            <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
              General
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              {isOwner
                ? "Update the project name, repository URL, or default branch."
                : "Project details can only be modified by the project owner."}
            </p>
          </div>

          {isOwner ? (
            <form onSubmit={handleSaveGeneral} className="space-y-4 px-5 py-5">
              {saveError && (
                <AlertBanner tone="error" onDismiss={() => setSaveError(null)}>
                  {saveError}
                </AlertBanner>
              )}
              {saveSuccess && (
                <AlertBanner tone="success" onDismiss={() => setSaveSuccess(null)}>
                  {saveSuccess}
                </AlertBanner>
              )}

              <div>
                <label
                  htmlFor="project-name"
                  className="block text-xs font-medium text-ink-secondary"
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
                  className={`mt-1.5 max-w-md ${DS_INPUT} disabled:opacity-50`}
                />
              </div>

              <div>
                <label
                  htmlFor="project-repo-url"
                  className="block text-xs font-medium text-ink-secondary"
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
                  className={`mt-1.5 max-w-lg ${DS_INPUT} font-mono text-xs disabled:cursor-not-allowed disabled:opacity-55`}
                />
                {hasDocuments && (
                  <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-ink-muted">
                    <Lock className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                    <span>
                      Repository URL cannot be attached or changed once documents exist in this project.
                    </span>
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="project-default-branch"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Default branch
                </label>
                <input
                  id="project-default-branch"
                  type="text"
                  disabled={generalBusy}
                  value={defaultBranch}
                  onChange={(e) => setDefaultBranch(e.target.value)}
                  className={`mt-1.5 max-w-xs ${DS_INPUT} font-mono text-xs disabled:opacity-50`}
                />
              </div>

              <div className="flex items-center justify-end border-t border-hairline-subtle pt-4">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={generalBusy}
                >
                  Save changes
                </Button>
              </div>
            </form>
          ) : (
            <dl className="divide-y divide-hairline-subtle px-5 text-[13px]">
              <div className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-xs font-medium text-ink-muted">Project name</dt>
                <dd className="text-ink-display">{project.name}</dd>
              </div>
              <div className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-xs font-medium text-ink-muted">Repository URL</dt>
                <dd className="font-mono text-xs text-ink-body">
                  {project.github_repo_url ?? "Markdown only"}
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-xs font-medium text-ink-muted">Default branch</dt>
                <dd className="font-mono text-xs text-ink-body">
                  {project.default_branch}
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-xs font-medium text-ink-muted">Last synced commit</dt>
                <dd className="font-mono text-xs text-ink-body tabular-nums">
                  {formatShortSha(project.last_synced_commit_sha)}
                </dd>
              </div>
            </dl>
          )}
        </section>

        {/* Collaborators */}
        <section className={DS_CARD}>
          <div className="flex flex-col gap-3 border-b border-hairline-subtle px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
                <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
                  Collaborators
                </h2>
                {!collaboratorsQuery.isLoading && (
                  <span className="rounded-ui-sm border border-hairline bg-layer-4 px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink-secondary tabular-nums">
                    {collaborators.length}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-ink-muted">
                Manage who can view, edit, or administer this project.
              </p>
            </div>

            {canLeave && user && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setLeaveModalOpen(true)}
              >
                <LogOut className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                <span>Leave project</span>
              </Button>
            )}
          </div>

          {(collabError || collabSuccess) && (
            <div className="px-5 pt-4">
              {collabError && (
                <AlertBanner tone="error" onDismiss={() => setCollabError(null)}>
                  {collabError}
                </AlertBanner>
              )}
              {collabSuccess && (
                <AlertBanner tone="success" onDismiss={() => setCollabSuccess(null)}>
                  {collabSuccess}
                </AlertBanner>
              )}
            </div>
          )}

          {collaboratorsQuery.isLoading ? (
            <Spinner label="Loading collaborators" />
          ) : collaboratorsQuery.isError ? (
            <div className="p-5">
              <AlertBanner tone="error">
                {collaboratorsQuery.error.message}
              </AlertBanner>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-hairline bg-layer-3 text-[11px] uppercase tracking-[0.14em] text-ink-muted">
                    <th className="px-5 py-2.5 font-normal">Member</th>
                    <th className="px-4 py-2.5 font-normal">Role</th>
                    <th className="px-4 py-2.5 font-normal">Joined</th>
                    {isOwner && (
                      <th className="px-5 py-2.5 text-right font-normal">Actions</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline-subtle">
                  {collaborators.map((member) => {
                    const isMemberOwner = member.role === "owner";
                    return (
                      <tr
                        key={member.user_id}
                        className="transition-colors duration-[140ms] hover:bg-layer-3"
                      >
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-3">
                            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-ui-sm border border-hairline bg-layer-4 text-xs font-medium text-ink-display">
                              {getInitials(member.name)}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-[13px] font-medium text-ink-display">
                                {member.name}
                              </p>
                              <p className="truncate text-xs text-ink-muted">
                                {member.email}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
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
                              className={`h-8 ${DS_SELECT}`}
                            >
                              <option value="editor" className="bg-layer-3 text-ink-body">
                                editor
                              </option>
                              <option value="viewer" className="bg-layer-3 text-ink-body">
                                viewer
                              </option>
                            </select>
                          ) : (
                            <Badge tone={isMemberOwner ? "green" : "neutral"}>
                              {member.role}
                            </Badge>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-ink-muted tabular-nums">
                          {formatRelativeDate(member.joined_at)}
                        </td>
                        {isOwner && (
                          <td className="px-5 py-3">
                            {!isMemberOwner && (
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Transfer ownership to ${member.name}`}
                                  onClick={() => setMemberToPromote(member)}
                                >
                                  <ArrowRightLeft
                                    className="h-3.5 w-3.5"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span>Transfer ownership</span>
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`Remove ${member.name}`}
                                  className="text-status-danger-fg hover:bg-status-danger-bg hover:text-status-danger-fg"
                                  onClick={() => setMemberToRemove(member)}
                                >
                                  <UserMinus
                                    className="h-3.5 w-3.5"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span>Remove</span>
                                </Button>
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

        {/* Webhook panel (Owner only) */}
        {isOwner && webhookPanel?.(project)}

        {/* Reindex panel (Owner or Editor) */}
        {canEditProject && reindexPanel?.(project)}

        {/* Danger zone (Owner only) */}
        {isOwner && (
          <section className="rounded-ui-lg border border-status-danger-border bg-status-danger-bg/40">
            <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldAlert
                    className="h-4 w-4 text-status-danger-fg"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <h2 className="text-[15px] font-medium tracking-[-0.02em] text-ink-display">
                    Danger zone
                  </h2>
                </div>
                <p className="mt-1 text-xs text-ink-secondary">
                  Permanently delete this project, its documents, and pending updates. Accounts are limited to 2 project deletions per month.
                </p>
              </div>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteModalOpen(true);
                }}
              >
                <Trash2 className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                <span>Delete project</span>
              </Button>
            </div>
          </section>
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
