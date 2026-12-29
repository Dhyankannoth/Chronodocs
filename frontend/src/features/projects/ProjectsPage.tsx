import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  FileText,
  FolderGit2,
  FolderKanban,
  GitBranch,
  GitCommitHorizontal,
  Plus,
} from "lucide-react";
import {
  ApiError,
  createProject,
  importDocumentsFromGitHub,
  inspectRepo,
  listDocuments,
  listPendingUpdates,
  listProjects,
  triggerGeneration,
} from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type {
  ProjectCreate,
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
import { formatShortSha } from "../../lib/rbac";
import {
  AlertBanner,
  Button,
  DS_INPUT,
  EmptyState,
  Modal,
  Spinner,
} from "../../components/ui";

const MAX_ACTIVE_PROJECTS = 2;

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

  const docQueries = useQueries({
    queries: projectsList.map((project) => ({
      queryKey: queryKeys.documents(project.id),
      queryFn: () => listDocuments(project.id),
      staleTime: 30_000,
    })),
  });

  const pendingQueries = useQueries({
    queries: projectsList.map((project) => ({
      queryKey: queryKeys.pendingUpdates(project.id, "pending"),
      queryFn: () => listPendingUpdates(project.id, "pending"),
      staleTime: 30_000,
    })),
  });

  const createMutation = useMutation({
    mutationFn: (payload: ProjectCreate) => createProject(payload),
    onSuccess: async (created) => {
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

  function openModal() {
    resetForm();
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
  ) {
    setIsFinalizingRepo(true);
    setFormError(null);
    setResumeStatus(
      mode === "generate"
        ? "Creating project and starting documentation generation..."
        : "Creating project and importing existing repository docs...",
    );

    let created: ProjectOut | null = null;
    try {
      created = await createProject(payload);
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

  async function inspectAndProceed(payload: {
    name: string;
    github_repo_url: string;
    default_branch: string;
  }) {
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

      await finalizeRepoProject(payload, "generate", false);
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
    setName(intent.name);
    setRepoUrl(intent.github_repo_url);
    setDefaultBranch(intent.default_branch);
    setModalOpen(true);

    void inspectAndProceed({
      name: intent.name,
      github_repo_url: intent.github_repo_url,
      default_branch: intent.default_branch,
    }).finally(() => {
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
        ...payload,
      });
      return;
    }

    void inspectAndProceed(payload);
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
          onClick={openModal}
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
        ) : projects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban className="h-5 w-5" strokeWidth={1.5} />}
            title="No projects yet"
            description="Connect a GitHub repository for commit-driven doc sync or start from Markdown imports"
            actions={
              <Button variant="primary" onClick={openModal}>
                <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                <span>Create first project</span>
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            {projects.map((project, index) => {
              const docQuery = docQueries[index];
              const pendingQuery = pendingQueries[index];

              const docCount = docQuery?.isSuccess ? docQuery.data.length : undefined;
              const pendingCount = pendingQuery?.data?.length ?? 0;

              return (
                <article
                  key={project.id}
                  className="usage-bento-card usage-bento-card-interactive group flex min-w-0 flex-col justify-between overflow-hidden transition-[background-color,border-color] duration-[150ms] ease-signature"
                >
                  <div className="p-6">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            project.github_repo_url
                              ? "bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.65)]"
                              : "bg-slate-500"
                          }`}
                          aria-hidden="true"
                        />
                        <Link
                          to={`/projects/${project.id}/docs`}
                          className="truncate text-base leading-6 font-medium text-white transition-colors duration-[150ms] hover:text-sky-300 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                        >
                          {project.name}
                        </Link>
                      </div>
                      <span className="usage-bento-pill shrink-0 rounded-full px-3 py-1 font-mono text-xs text-slate-300">
                        {project.role}
                      </span>
                    </div>

                    <div className="mt-3.5 min-w-0 text-xs text-slate-300">
                      {project.github_repo_url ? (
                        <a
                          href={project.github_repo_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex max-w-full min-w-0 items-center gap-2 font-mono text-slate-200 transition-colors duration-[150ms] hover:text-sky-300 hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                          title={project.github_repo_url}
                        >
                          <FolderGit2
                            className="h-4 w-4 shrink-0 text-slate-400"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {repoDisplayLabel(project.github_repo_url)}
                          </span>
                        </a>
                      ) : (
                        <span className="inline-flex items-center gap-2 text-slate-400">
                          <FileText
                            className="h-4 w-4 shrink-0"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span>Markdown only</span>
                        </span>
                      )}
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 font-mono text-xs text-slate-400 tabular-nums">
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <GitBranch
                          className="h-4 w-4 shrink-0"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                        <span className="truncate">{project.default_branch}</span>
                      </span>
                      <span
                        className="inline-flex items-center gap-2"
                        title={project.last_synced_commit_sha ?? undefined}
                      >
                        <GitCommitHorizontal
                          className="h-4 w-4 shrink-0"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                        <span>{formatShortSha(project.last_synced_commit_sha)}</span>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 border-t border-white/[0.08] px-6 py-4 text-xs">
                    <div className="flex min-w-0 items-center gap-4 font-mono tabular-nums">
                      <span className="text-slate-300">
                        {docCount === undefined
                          ? "— docs"
                          : `${docCount} ${docCount === 1 ? "doc" : "docs"}`}
                      </span>
                      {pendingCount > 0 && (
                        <Link
                          to={`/projects/${project.id}/updates`}
                          className="inline-flex items-center gap-1.5 truncate text-sky-300 transition-colors duration-[150ms] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan"
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-sky-400"
                            aria-hidden="true"
                          />
                          <span>{pendingCount} pending</span>
                        </Link>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-4">
                      <Link
                        to={`/projects/${project.id}/settings`}
                        aria-label={`Settings for ${project.name}`}
                        className="text-slate-400 transition-colors duration-[150ms] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan"
                      >
                        Settings
                      </Link>
                      <Link
                        to={`/projects/${project.id}/docs`}
                        className="inline-flex items-center gap-1 font-medium text-sky-300 transition-colors duration-[150ms] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan"
                      >
                        <span>Open</span>
                        <ArrowUpRight
                          className="h-4 w-4 transition-transform duration-[150ms] ease-signature group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      </Link>
                    </div>
                  </div>
                </article>
              );
            })}

            {activeCount === 1 && (
              <button
                type="button"
                onClick={openModal}
                className="usage-bento-card-dashed group flex min-h-[180px] flex-col justify-between p-6 text-left transition-[background-color,border-color] duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
              >
                <div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-base leading-6 font-medium text-white">
                      Add project
                    </span>
                    <span className="usage-bento-pill rounded-full px-3 py-1 font-mono text-xs text-slate-400 tabular-nums">
                      Slot 2 of {MAX_ACTIVE_PROJECTS}
                    </span>
                  </div>
                  <p className="mt-3 text-xs leading-5 text-slate-400">
                    Connect a GitHub repository or start from Markdown
                  </p>
                </div>
                <div className="mt-5 flex items-center justify-between border-t border-white/[0.08] pt-4 text-xs font-medium text-slate-300 transition-colors duration-[150ms] group-hover:text-sky-300">
                  <span>Create project</span>
                  <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                </div>
              </button>
            )}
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
          <form onSubmit={handleSubmit} className="space-y-4">
            {resumeStatus && <AlertBanner tone="info">{resumeStatus}</AlertBanner>}
            {formError && <AlertBanner tone="error">{formError}</AlertBanner>}

            <div>
              <label
                htmlFor="new-project-name"
                className="block text-xs font-medium text-ink-secondary"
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
                className={`mt-2 ${DS_INPUT} disabled:opacity-50`}
              />
            </div>

            <div>
              <label
                htmlFor="new-project-repo"
                className="block text-xs font-medium text-ink-secondary"
              >
                GitHub repository URL{" "}
                <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <input
                id="new-project-repo"
                type="url"
                disabled={busy}
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="https://github.com/org/repo"
                className={`mt-2 ${DS_INPUT} font-mono text-xs disabled:opacity-50`}
              />
              <p className="mt-2 text-xs text-ink-muted">
                Leave blank to use Chronodoc with Markdown imports only
              </p>
            </div>

            <div>
              <label
                htmlFor="new-project-branch"
                className="block text-xs font-medium text-ink-secondary"
              >
                Default branch
              </label>
              <input
                id="new-project-branch"
                type="text"
                disabled={busy}
                value={defaultBranch}
                onChange={(e) => setDefaultBranch(e.target.value)}
                placeholder="main"
                className={`mt-2 ${DS_INPUT} font-mono text-xs disabled:opacity-50`}
              />
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
              <Button variant="secondary" onClick={closeModal} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={busy}>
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
