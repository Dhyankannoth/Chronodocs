import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FileText,
  FolderKanban,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequestDraft,
  Plus,
  Settings,
} from "lucide-react";
import {
  ApiError,
  createProject,
  importDocumentsFromGitHub,
  inspectRepo,
  listProjects,
  triggerGeneration,
} from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { ProjectCreate, ProjectOut, RepoInspectOut } from "../../api/types";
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
  Badge,
  Button,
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

  // GitHub link / repo inspection flow state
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
        if (err instanceof ApiError && err.status === 400 && err.message.toLowerCase().includes("link a github")) {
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
      if (err instanceof ApiError && err.status === 400 && err.message.toLowerCase().includes("link a github")) {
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
      setFormError("GitHub repository URL must look like https://github.com/<owner>/<repo>.");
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
        queryClient.invalidateQueries({ queryKey: queryKeys.jobs(partialFailure.project.id) }),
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

  const projects = projectsQuery.data ?? [];
  const activeCount = projects.length;
  const atProjectCap = activeCount >= MAX_ACTIVE_PROJECTS;
  const busy = createMutation.isPending || isInspecting || isFinalizingRepo;

  return (
    <div className="mx-auto max-w-5xl px-6 py-8 md:px-10">
      <div className="flex flex-col gap-4 border-b border-stone-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
            Projects
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-600">
            <span className="tabular-nums">
              {activeCount} / {MAX_ACTIVE_PROJECTS} active projects
            </span>
            {atProjectCap && !projectsQuery.isLoading && (
              <span className="text-xs text-amber-800">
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
        <div className="mt-5">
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

      <div className="mt-6">
        {projectsQuery.isLoading ? (
          <Spinner label="Loading projects" />
        ) : projectsQuery.isError ? (
          <AlertBanner tone="error" title="Could not load projects">
            {projectsQuery.error.message}
          </AlertBanner>
        ) : projects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban className="h-8 w-8" strokeWidth={1.5} />}
            title="No projects yet"
            description="Create a project to import Markdown documentation or connect a GitHub repository for automated sync updates."
            actions={
              <Button variant="primary" onClick={openModal}>
                <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                <span>New project</span>
              </Button>
            }
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-stone-200 bg-white">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50/70 text-xs font-medium text-zinc-500">
                    <th className="px-5 py-3 font-medium">Project</th>
                    <th className="px-4 py-3 font-medium">Repository</th>
                    <th className="px-4 py-3 font-medium">Branch</th>
                    <th className="px-4 py-3 font-medium">Last commit</th>
                    <th className="px-5 py-3 text-right font-medium">Links</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {projects.map((project) => (
                    <tr
                      key={project.id}
                      className="transition-colors hover:bg-stone-50/60"
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2.5">
                          <Link
                            to={`/projects/${project.id}/docs`}
                            className="font-medium text-zinc-900 hover:text-teal-700"
                          >
                            {project.name}
                          </Link>
                          <Badge tone={project.role === "owner" ? "teal" : "neutral"}>
                            {project.role}
                          </Badge>
                        </div>
                      </td>
                      <td className="max-w-[240px] px-4 py-3.5">
                        {project.github_repo_url ? (
                          <a
                            href={project.github_repo_url}
                            target="_blank"
                            rel="noreferrer"
                            className="block truncate font-mono text-xs text-zinc-600 hover:text-zinc-900 hover:underline"
                            title={project.github_repo_url}
                          >
                            {repoDisplayLabel(project.github_repo_url)}
                          </a>
                        ) : (
                          <span className="text-xs text-zinc-500">Markdown only</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-zinc-700">
                          <GitBranch
                            className="h-3.5 w-3.5 text-zinc-400"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          {project.default_branch}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className="inline-flex items-center gap-1 font-mono text-xs text-zinc-600"
                          title={project.last_synced_commit_sha ?? undefined}
                        >
                          <GitCommitHorizontal
                            className="h-3.5 w-3.5 text-zinc-400"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          {formatShortSha(project.last_synced_commit_sha)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-1">
                          <Link
                            to={`/projects/${project.id}/docs`}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-stone-100 hover:text-zinc-900"
                          >
                            <FileText className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                            <span>Docs</span>
                          </Link>
                          <Link
                            to={`/projects/${project.id}/updates`}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-stone-100 hover:text-zinc-900"
                          >
                            <GitPullRequestDraft className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                            <span>Updates</span>
                          </Link>
                          <Link
                            to={`/projects/${project.id}/settings`}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-stone-100 hover:text-zinc-900"
                          >
                            <Settings className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                            <span>Settings</span>
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <Modal
        open={modalOpen}
        title={inspection ? "Existing documentation found" : "New project"}
        description={
          inspection
            ? "Choose whether to generate fresh AI documentation or import the repository's Markdown files."
            : "Start with Markdown documentation or connect a GitHub repository."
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
                className="block text-xs font-medium text-zinc-700"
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
                className="mt-1.5 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 disabled:bg-stone-50"
              />
            </div>

            <div>
              <label
                htmlFor="new-project-repo"
                className="block text-xs font-medium text-zinc-700"
              >
                GitHub repository URL <span className="font-normal text-zinc-400">(optional)</span>
              </label>
              <input
                id="new-project-repo"
                type="url"
                disabled={busy}
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="https://github.com/org/repo"
                className="mt-1.5 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 disabled:bg-stone-50"
              />
              <p className="mt-1 text-xs text-zinc-500">
                Leave blank to use Chronodoc with Markdown imports only.
              </p>
            </div>

            <div>
              <label
                htmlFor="new-project-branch"
                className="block text-xs font-medium text-zinc-700"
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
                className="mt-1.5 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 disabled:bg-stone-50"
              />
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-stone-100 pt-4">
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
