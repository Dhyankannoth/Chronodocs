import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  GitBranch,
  Plus,
} from "lucide-react";
import {
  ApiError,
  createProject,
  importDocumentsFromGitHub,
  inspectRepo,
  listPendingUpdates,
  listProjects,
  triggerGeneration,
} from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type {
  ProjectCreate,
  ProjectListItem,
  ProjectOut,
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
  AlertBanner,
  Button,
  Modal,
  Spinner,
} from "../../components/ui";

const MAX_ACTIVE_PROJECTS = 2;

type ProjectSlotIndex = 0 | 1;
type ProjectSlotIds = [string | null, string | null];

function getSlotsStorageKey(userId: string | undefined): string {
  return `chronodoc.projectSlots.${userId ?? "default"}`;
}

function readStoredSlots(userId: string | undefined): ProjectSlotIds {
  try {
    const raw = window.localStorage.getItem(getSlotsStorageKey(userId));
    if (!raw) return [null, null];
    const parsed: unknown = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      (parsed[0] === null || typeof parsed[0] === "string") &&
      (parsed[1] === null || typeof parsed[1] === "string")
    ) {
      return [parsed[0], parsed[1]];
    }
    return [null, null];
  } catch {
    return [null, null];
  }
}

function writeStoredSlots(
  userId: string | undefined,
  slots: ProjectSlotIds,
): void {
  try {
    window.localStorage.setItem(
      getSlotsStorageKey(userId),
      JSON.stringify(slots),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function reconcileProjectSlots(
  projects: ProjectListItem[],
  stored: ProjectSlotIds,
): [ProjectListItem | null, ProjectListItem | null] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const result: [ProjectListItem | null, ProjectListItem | null] = [null, null];
  const placed = new Set<string>();

  for (const idx of [0, 1] as const) {
    const id = stored[idx];
    if (id && !placed.has(id)) {
      const match = byId.get(id);
      if (match) {
        result[idx] = match;
        placed.add(id);
      }
    }
  }

  for (const project of projects) {
    if (placed.has(project.id)) continue;
    const openIdx = result[0] === null ? 0 : result[1] === null ? 1 : -1;
    if (openIdx === -1) break;
    result[openIdx] = project;
    placed.add(project.id);
  }

  return result;
}

const MODAL_INPUT =
  "h-11 w-full rounded-xl border border-white/[0.10] bg-white/[0.035] px-3.5 text-sm text-white placeholder:text-slate-500 transition-[border-color,background-color,box-shadow] duration-[150ms] ease-signature hover:border-white/[0.18] focus:border-white/35 focus:bg-white/[0.055] focus:outline-none focus:ring-2 focus:ring-white/10 disabled:cursor-not-allowed disabled:opacity-50";

function formatCreateError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) {
      return err.message && !err.message.startsWith("Request failed")
        ? err.message
        : "You have reached the limit of 2 active projects. Delete an existing project before creating a new one.";
    }
    if (err.status === 400) {
      return err.message || "Please check the project details and try again.";
    }
    if (err.status === 402) {
      return err.message || "Insufficient token balance to start documentation generation.";
    }
    if (err.status === 403) {
      return err.message || "You do not have permission to access this repository.";
    }
    if (err.status === 429) {
      return err.message || "Too many requests. Please wait and try again.";
    }
    if (err.status === 502) {
      return err.message || "Could not verify repository details with upstream service.";
    }
    return err.message;
  }
  return err instanceof Error ? err.message : "Could not create project.";
}

function repoDisplayLabel(url: string | null): string {
  if (!url) return "Markdown only";
  try {
    const parsed = new URL(url);
    return parsed.pathname.replace(/^\/+/, "") || url;
  } catch {
    return url;
  }
}

interface PartialFailureState {
  project: ProjectOut;
  message: string;
  canImportRepoDocs: boolean;
}

export function ProjectsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, refetchUser } = useAuth();

  const [modalOpen, setModalOpen] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<ProjectSlotIndex>(0);
  const slotsStorageKey = getSlotsStorageKey(user?.id);
  const [slotState, setSlotState] = useState<{
    key: string;
    ids: ProjectSlotIds;
  }>(() => ({
    key: slotsStorageKey,
    ids: readStoredSlots(user?.id),
  }));
  const storedSlotIds: ProjectSlotIds =
    slotState.key === slotsStorageKey
      ? slotState.ids
      : readStoredSlots(user?.id);
  const [name, setName] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [formError, setFormError] = useState<string | null>(null);

  const [linkModalIntent, setLinkModalIntent] = useState<PendingGitHubIntent | null>(null);
  const [inspection, setInspection] = useState<RepoInspectOut | null>(null);
  const [generateDocsChecked, setGenerateDocsChecked] = useState(true);
  const [isInspecting, setIsInspecting] = useState(false);
  const [isFinalizingRepo, setIsFinalizingRepo] = useState(false);
  const [resumeStatus, setResumeStatus] = useState<string | null>(null);
  const [partialFailure, setPartialFailure] = useState<PartialFailureState | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);

  const resumingRef = useRef(false);
  const hasGitHub = user?.linked_providers.includes("github") ?? false;

  const projectsQuery = useQuery({
    queryKey: queryKeys.projects,
    queryFn: listProjects,
  });

  const projectsList = projectsQuery.data ?? [];
  const slottedProjects = reconcileProjectSlots(projectsList, storedSlotIds);
  const firstOpenSlot: ProjectSlotIndex = slottedProjects[0] === null ? 0 : 1;

  useEffect(() => {
    if (slotState.key !== slotsStorageKey) {
      setSlotState({
        key: slotsStorageKey,
        ids: readStoredSlots(user?.id),
      });
    }
  }, [slotState.key, slotsStorageKey, user?.id]);

  useEffect(() => {
    if (!projectsQuery.isSuccess || !user?.id || slotState.key !== slotsStorageKey) {
      return;
    }
    const next: ProjectSlotIds = [
      slottedProjects[0]?.id ?? null,
      slottedProjects[1]?.id ?? null,
    ];
    if (next[0] !== slotState.ids[0] || next[1] !== slotState.ids[1]) {
      setSlotState({ key: slotsStorageKey, ids: next });
      writeStoredSlots(user.id, next);
    }
  }, [
    projectsQuery.isSuccess,
    slottedProjects[0]?.id,
    slottedProjects[1]?.id,
    slotState.key,
    slotState.ids[0],
    slotState.ids[1],
    slotsStorageKey,
    user?.id,
  ]);

  function assignProjectToSlot(
    projectId: string,
    preferredSlot: ProjectSlotIndex,
  ) {
    const next: ProjectSlotIds = [
      slottedProjects[0]?.id ?? null,
      slottedProjects[1]?.id ?? null,
    ];
    if (next[preferredSlot] === null) {
      next[preferredSlot] = projectId;
    } else {
      const otherSlot: ProjectSlotIndex = preferredSlot === 0 ? 1 : 0;
      if (next[otherSlot] === null) {
        next[otherSlot] = projectId;
      }
    }
    setSlotState({ key: slotsStorageKey, ids: next });
    writeStoredSlots(user?.id, next);
  }

  const pendingQueries = useQueries({
    queries: projectsList.map((project) => ({
      queryKey: queryKeys.pendingUpdates(project.id, "pending"),
      queryFn: () => listPendingUpdates(project.id, "pending"),
      staleTime: 30_000,
    })),
  });

  const pendingCountByProjectId = new Map<string, number>();
  projectsList.forEach((project, idx) => {
    pendingCountByProjectId.set(
      project.id,
      pendingQueries[idx]?.data?.length ?? 0,
    );
  });

  const createMutation = useMutation({
    mutationFn: (payload: ProjectCreate) => createProject(payload),
    onSuccess: async (created) => {
      assignProjectToSlot(created.id, selectedSlot);
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      setModalOpen(false);
      resetForm();
      navigate(`/projects/${created.id}/docs`);
    },
    onError: (err) => {
      setFormError(formatCreateError(err));
    },
  });

  function resetForm() {
    setName("");
    setRepoUrl("");
    setDefaultBranch("main");
    setFormError(null);
    setInspection(null);
    setGenerateDocsChecked(true);
    setIsInspecting(false);
    setIsFinalizingRepo(false);
  }

  function openModal(slot?: ProjectSlotIndex) {
    resetForm();
    setSelectedSlot(slot ?? firstOpenSlot);
    setModalOpen(true);
  }

  function closeModal() {
    if (createMutation.isPending || isInspecting || isFinalizingRepo) return;
    setModalOpen(false);
    setFormError(null);
    setInspection(null);
    setGenerateDocsChecked(true);
  }

  async function finalizeRepoProject(
    payload: { name: string; github_repo_url: string; default_branch: string },
    mode: "generate" | "import",
    canImportRepoDocs: boolean,
    slotOverride?: ProjectSlotIndex,
  ) {
    setIsFinalizingRepo(true);
    setFormError(null);
    setResumeStatus(
      mode === "generate"
        ? "Creating project and starting documentation generation..."
        : "Creating project and importing existing repository docs...",
    );

    const targetSlot = slotOverride ?? selectedSlot;
    let created: ProjectOut | null = null;
    try {
      created = await createProject(payload);
      assignProjectToSlot(created.id, targetSlot);
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects });

      if (mode === "generate") {
        await triggerGeneration(created.id);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.jobs(created.id) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.me }),
          queryClient.invalidateQueries({ queryKey: queryKeys.usageAll }),
        ]);
        setModalOpen(false);
        setResumeStatus(null);
        resetForm();
        navigate(`/projects/${created.id}/jobs`);
      } else {
        await importDocumentsFromGitHub(created.id);
        await queryClient.invalidateQueries({
          queryKey: queryKeys.documents(created.id),
        });
        setModalOpen(false);
        setResumeStatus(null);
        resetForm();
        navigate(`/projects/${created.id}/docs`);
      }
    } catch (err) {
      setResumeStatus(null);
      if (created) {
        setModalOpen(false);
        setInspection(null);
        setPartialFailure({
          project: created,
          message: formatCreateError(err),
          canImportRepoDocs,
        });
      } else {
        if (
          err instanceof ApiError &&
          err.status === 400 &&
          err.message.toLowerCase().includes("link a github")
        ) {
          await refetchUser();
          if (user) {
            setModalOpen(false);
            setLinkModalIntent({
              kind: "create_with_repo",
              userId: user.id,
              createdAt: Date.now(),
              slotIndex: targetSlot,
              ...payload,
            });
            return;
          }
        }
        setModalOpen(true);
        setFormError(formatCreateError(err));
      }
    } finally {
      setIsFinalizingRepo(false);
    }
  }

  async function inspectAndProceed(
    payload: {
      name: string;
      github_repo_url: string;
      default_branch: string;
    },
    slotOverride?: ProjectSlotIndex,
  ) {
    const targetSlot = slotOverride ?? selectedSlot;
    setIsInspecting(true);
    setFormError(null);
    setResumeStatus("Inspecting repository for existing documentation...");

    try {
      const result = await inspectRepo({
        github_repo_url: payload.github_repo_url,
        default_branch: payload.default_branch,
      });

      if (result.has_existing_docs) {
        setResumeStatus(null);
        setInspection(result);
        setGenerateDocsChecked(true);
        setModalOpen(true);
        return;
      }

      await finalizeRepoProject(payload, "generate", false, targetSlot);
    } catch (err) {
      setResumeStatus(null);
      if (
        err instanceof ApiError &&
        err.status === 400 &&
        err.message.toLowerCase().includes("link a github")
      ) {
        await refetchUser();
        if (user) {
          setModalOpen(false);
          setLinkModalIntent({
            kind: "create_with_repo",
            userId: user.id,
            createdAt: Date.now(),
            slotIndex: targetSlot,
            ...payload,
          });
          return;
        }
      }
      setModalOpen(true);
      setFormError(formatCreateError(err));
    } finally {
      setIsInspecting(false);
    }
  }

  useEffect(() => {
    if (!user || resumingRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("linked") !== "github") return;
    if (!user.linked_providers.includes("github")) return;

    const intent = consumePendingGitHubIntent(user.id, "create_with_repo");
    params.delete("linked");
    const qs = params.toString();
    window.history.replaceState(
      {},
      "",
      `${window.location.pathname}${qs ? `?${qs}` : ""}`,
    );

    if (!intent || intent.kind !== "create_with_repo") return;

    resumingRef.current = true;
    const restoredSlot: ProjectSlotIndex | undefined =
      intent.slotIndex === 0 || intent.slotIndex === 1
        ? intent.slotIndex
        : undefined;
    if (restoredSlot !== undefined) {
      setSelectedSlot(restoredSlot);
    }
    setName(intent.name);
    setRepoUrl(intent.github_repo_url);
    setDefaultBranch(intent.default_branch);
    setModalOpen(true);

    void inspectAndProceed(
      {
        name: intent.name,
        github_repo_url: intent.github_repo_url,
        default_branch: intent.default_branch,
      },
      restoredSlot,
    ).finally(() => {
      resumingRef.current = false;
    });
  }, [user]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("Project name is required.");
      return;
    }

    const trimmedRepo = repoUrl.trim();
    const trimmedBranch = defaultBranch.trim() || "main";

    if (!trimmedRepo) {
      setFormError(null);
      createMutation.mutate({
        name: trimmedName,
        github_repo_url: null,
        default_branch: trimmedBranch,
      });
      return;
    }

    if (!isValidGitHubRepoUrl(trimmedRepo)) {
      setFormError(
        "GitHub repository URL must look like https://github.com/<owner>/<repo>.",
      );
      return;
    }

    const normalizedRepo = normalizeGitHubRepoUrl(trimmedRepo);
    const payload = {
      name: trimmedName,
      github_repo_url: normalizedRepo,
      default_branch: trimmedBranch,
    };

    if (!hasGitHub && user) {
      setFormError(null);
      setModalOpen(false);
      setLinkModalIntent({
        kind: "create_with_repo",
        userId: user.id,
        createdAt: Date.now(),
        slotIndex: selectedSlot,
        ...payload,
      });
      return;
    }

    void inspectAndProceed(payload, selectedSlot);
  }

  async function handleConfirmAfterInspect() {
    if (!inspection) return;
    await finalizeRepoProject(
      {
        name: name.trim(),
        github_repo_url: inspection.repo_url,
        default_branch: inspection.default_branch,
      },
      generateDocsChecked ? "generate" : "import",
      inspection.has_existing_docs,
    );
  }

  async function handleRetryGeneration() {
    if (!partialFailure) return;
    setRecoveryBusy(true);
    try {
      await triggerGeneration(partialFailure.project.id);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.jobs(partialFailure.project.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.me }),
        queryClient.invalidateQueries({ queryKey: queryKeys.usageAll }),
      ]);
      const targetId = partialFailure.project.id;
      setPartialFailure(null);
      navigate(`/projects/${targetId}/jobs`);
    } catch (err) {
      setPartialFailure({
        ...partialFailure,
        message: formatCreateError(err),
      });
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function handleRecoveryImportDocs() {
    if (!partialFailure) return;
    setRecoveryBusy(true);
    try {
      await importDocumentsFromGitHub(partialFailure.project.id);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.documents(partialFailure.project.id),
      });
      const targetId = partialFailure.project.id;
      setPartialFailure(null);
      navigate(`/projects/${targetId}/docs`);
    } catch (err) {
      setPartialFailure({
        ...partialFailure,
        message: formatCreateError(err),
      });
    } finally {
      setRecoveryBusy(false);
    }
  }

  const projects = projectsList;
  const activeCount = projects.length;
  const atProjectCap = activeCount >= MAX_ACTIVE_PROJECTS;
  const busy = createMutation.isPending || isInspecting || isFinalizingRepo;

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-4 border-b border-hairline pb-8 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[36px] leading-[1.1] font-medium tracking-[-0.04em] text-ink-display">
            Projects
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="font-mono text-xs text-ink-secondary tabular-nums">
              {activeCount} / {MAX_ACTIVE_PROJECTS} active projects
            </span>
            {atProjectCap && !projectsQuery.isLoading && (
              <span className="text-xs text-status-warning-fg">
                Project limit reached. Delete a project to create another.
              </span>
            )}
          </div>
        </div>

        <Button
          variant="primary"
          disabled={atProjectCap || projectsQuery.isLoading}
          onClick={() => openModal()}
        >
          <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>New project</span>
        </Button>
      </div>

      {partialFailure && (
        <div className="mt-6">
          <AlertBanner
            tone="warning"
            title={`Project "${partialFailure.project.name}" was created, but documentation setup did not complete`}
            onDismiss={() => setPartialFailure(null)}
          >
            <p>{partialFailure.message}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="primary"
                loading={recoveryBusy}
                onClick={handleRetryGeneration}
              >
                Retry generation
              </Button>
              {partialFailure.canImportRepoDocs && (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={recoveryBusy}
                  onClick={handleRecoveryImportDocs}
                >
                  Import existing repo docs
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const targetId = partialFailure.project.id;
                  setPartialFailure(null);
                  navigate(`/projects/${targetId}/docs`);
                }}
              >
                Open project
              </Button>
            </div>
          </AlertBanner>
        </div>
      )}

      <div className="mt-8">
        {projectsQuery.isLoading ? (
          <div className="usage-bento-card p-8">
            <Spinner label="Loading projects" />
          </div>
        ) : projectsQuery.isError ? (
          <AlertBanner tone="error" title="Could not load projects">
            {projectsQuery.error.message}
          </AlertBanner>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            {slottedProjects.map((project, index) => {
              const slotIndex = index as ProjectSlotIndex;

              if (!project) {
                return (
                  <button
                    key={`slot-${slotIndex}`}
                    type="button"
                    onClick={() => openModal(slotIndex)}
                    className="usage-bento-card-dashed group relative flex min-h-[224px] flex-col items-center justify-center p-6 text-center transition-[background-color,border-color,transform] duration-[180ms] ease-signature hover:scale-[1.015] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 motion-reduce:hover:scale-100"
                  >
                    <span
                      className="pointer-events-none absolute right-6 top-6 inline-flex h-6 w-6 items-center justify-center text-slate-500 transition-colors duration-[150ms] group-hover:text-white"
                      aria-hidden="true"
                    >
                      <Plus className="h-4 w-4" strokeWidth={1.5} />
                    </span>

                    <div className="w-full max-w-[85%]">
                      <span className="block truncate text-[28px] leading-[1.15] font-medium tracking-[-0.03em] text-slate-200 transition-colors duration-[150ms] group-hover:text-white sm:text-[32px]">
                        Add project
                      </span>
                      <p className="mt-2 text-xs text-slate-400">
                        Connect a GitHub repository or start from Markdown
                      </p>
                    </div>

                    <span className="absolute bottom-6 left-6 font-mono text-xs text-slate-500 tabular-nums">
                      Slot {slotIndex + 1} of {MAX_ACTIVE_PROJECTS}
                    </span>
                  </button>
                );
              }

              const pendingCount = pendingCountByProjectId.get(project.id) ?? 0;

              return (
                <article
                  key={project.id}
                  className="usage-bento-card usage-bento-card-interactive group relative flex min-h-[224px] min-w-0 cursor-pointer flex-col items-center justify-center p-6 text-center transition-[background-color,border-color,transform,box-shadow] duration-[180ms] ease-signature hover:scale-[1.015] hover:shadow-[0_20px_44px_-20px_rgba(0,0,0,0.85)] focus-within:border-white/30 focus-within:ring-1 focus-within:ring-sky-400/50 motion-reduce:hover:scale-100"
                >
                  <span
                    className="pointer-events-none absolute right-6 top-6 inline-flex h-6 w-6 items-center justify-center text-slate-500 transition-colors duration-[150ms] group-hover:text-white"
                    aria-hidden="true"
                  >
                    <ArrowUpRight
                      className="h-4 w-4 transition-transform duration-[150ms] ease-signature group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                      strokeWidth={1.5}
                    />
                  </span>

                  <div className="w-full max-w-[85%]">
                    <Link
                      to={`/projects/${project.id}/docs`}
                      className="block truncate text-[28px] leading-[1.15] font-medium tracking-[-0.03em] text-white transition-colors duration-[150ms] group-hover:text-sky-100 focus-visible:outline-none sm:text-[32px] after:absolute after:inset-0 after:content-['']"
                    >
                      {project.name}
                    </Link>
                    {project.github_repo_url ? (
                      <p
                        title={project.github_repo_url}
                        className="mt-2 truncate font-mono text-xs text-slate-400"
                      >
                        {repoDisplayLabel(project.github_repo_url)}
                      </p>
                    ) : (
                      <p className="mt-2 truncate text-xs text-slate-500">
                        Markdown only
                      </p>
                    )}
                  </div>

                  {pendingCount > 0 && (
                    <Link
                      to={`/projects/${project.id}/updates`}
                      className="absolute bottom-6 left-6 z-10 font-mono text-xs text-sky-300 tabular-nums transition-colors duration-[150ms] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                    >
                      {pendingCount} pending
                    </Link>
                  )}

                  <Link
                    to={`/projects/${project.id}/settings`}
                    aria-label={`Settings for ${project.name}`}
                    className="absolute bottom-6 right-6 z-10 text-xs text-slate-400 opacity-75 transition-[color,opacity] duration-[150ms] group-hover:opacity-100 hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                  >
                    Settings
                  </Link>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <Modal
        open={modalOpen}
        title={inspection ? "Existing documentation found" : "New project"}
        description={
          inspection
            ? "Choose whether to generate fresh AI documentation or import the repository's Markdown files"
            : "Start with Markdown documentation or connect a GitHub repository"
        }
        onClose={closeModal}
      >
        {inspection ? (
          <RepoDocsConfirmStep
            inspection={inspection}
            actionPrefix="Create"
            generateDocs={generateDocsChecked}
            onGenerateDocsChange={setGenerateDocsChecked}
            isSubmitting={isFinalizingRepo}
            error={formError}
            onBack={() => {
              if (!isFinalizingRepo) {
                setInspection(null);
                setFormError(null);
              }
            }}
            onConfirm={() => {
              void handleConfirmAfterInspect();
            }}
          />
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            {resumeStatus && <AlertBanner tone="info">{resumeStatus}</AlertBanner>}
            {formError && <AlertBanner tone="error">{formError}</AlertBanner>}

            <div>
              <label
                htmlFor="new-project-name"
                className="block text-[13px] font-medium text-slate-200"
              >
                Project name
              </label>
              <input
                id="new-project-name"
                type="text"
                required
                autoFocus
                disabled={busy}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Atlas API"
                className={`mt-2 ${MODAL_INPUT}`}
              />
            </div>

            <div>
              <span className="block text-[13px] font-medium text-slate-200">
                Project slot
              </span>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {([0, 1] as const).map((slotIdx) => {
                  const occupant = slottedProjects[slotIdx];
                  const isOccupied = occupant !== null;
                  const isSelected = selectedSlot === slotIdx && !isOccupied;

                  return (
                    <button
                      key={slotIdx}
                      type="button"
                      disabled={busy || isOccupied}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedSlot(slotIdx)}
                      className={`flex min-w-0 flex-col items-start rounded-xl border px-3.5 py-2.5 text-left transition-[background-color,border-color,color] duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2 ${
                        isOccupied
                          ? "cursor-not-allowed border-white/[0.06] bg-white/[0.02] text-slate-500 opacity-45"
                          : isSelected
                            ? "border-white/30 bg-white/[0.10] text-white"
                            : "border-white/[0.10] bg-white/[0.03] text-slate-400 hover:border-white/[0.18] hover:text-slate-200"
                      }`}
                    >
                      <span className="font-mono text-xs font-medium tabular-nums">
                        Slot {slotIdx + 1}
                      </span>
                      <span className="mt-0.5 w-full truncate text-xs text-slate-400">
                        {isOccupied ? occupant.name : "Available"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-4 border-t border-white/[0.08] pt-5">
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <label
                    htmlFor="new-project-repo"
                    className="block text-[13px] font-medium text-slate-200"
                  >
                    GitHub repository URL
                  </label>
                  <span className="text-xs text-slate-500">Optional</span>
                </div>
                <input
                  id="new-project-repo"
                  type="url"
                  disabled={busy}
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/org/repo"
                  className={`mt-2 ${MODAL_INPUT} font-mono text-[13px]`}
                />
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  Leave blank to use Chronodoc with Markdown imports only.
                </p>
              </div>

              <div>
                <label
                  htmlFor="new-project-branch"
                  className="block text-[13px] font-medium text-slate-200"
                >
                  Default branch
                </label>
                <div className="relative mt-2">
                  <GitBranch
                    className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <input
                    id="new-project-branch"
                    type="text"
                    disabled={busy}
                    value={defaultBranch}
                    onChange={(e) => setDefaultBranch(e.target.value)}
                    placeholder="main"
                    className={`${MODAL_INPUT} pl-9 font-mono text-[13px]`}
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] pt-5">
              <Button
                variant="secondary"
                onClick={closeModal}
                disabled={busy}
                className="h-10 rounded-xl border-white/[0.10] bg-white/[0.04] px-4 text-sm text-slate-300 hover:border-white/[0.18] hover:bg-white/[0.08] hover:text-white"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={busy}
                className="h-10 rounded-xl bg-white px-5 text-sm text-slate-950 hover:bg-slate-100"
              >
                {repoUrl.trim() ? "Continue" : "Create project"}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {linkModalIntent && linkModalIntent.kind === "create_with_repo" && (
        <LinkGitHubModal
          open
          projectName={linkModalIntent.name}
          repoUrl={linkModalIntent.github_repo_url}
          defaultBranch={linkModalIntent.default_branch}
          nextPath="/projects"
          intent={linkModalIntent}
          onClose={() => {
            setLinkModalIntent(null);
            setModalOpen(true);
          }}
        />
      )}
    </div>
  );
}
