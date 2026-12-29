import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useMatch, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  BarChart3,
  ChevronDown,
  Coins,
  FileText,
  FolderKanban,
  GitPullRequestDraft,
  LogOut,
  Search,
  Settings,
  User,
} from "lucide-react";
import {
  getProject,
  listPendingUpdates,
  listProjects,
} from "../api/client";
import { queryKeys } from "../api/queryKeys";
import { useAuth } from "../auth/AuthContext";
import { getInitials } from "../lib/rbac";
import { ChronodocMark } from "./ChronodocMark";
import { AlertBanner, Badge, Button, Spinner } from "./ui";

interface AppShellProps {
  searchTrigger?: ReactNode;
  children?: ReactNode;
}

const navItemClass = ({ isActive }: { isActive: boolean }) =>
  `relative flex h-9 items-center justify-center gap-2 rounded-ui-sm px-2 text-sm transition-[background-color,color] duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1 md:justify-start md:px-3 ${isActive
    ? "bg-white/[0.06] font-medium text-ink-display before:absolute before:left-0 before:top-2 before:bottom-2 before:w-[2px] before:rounded-full before:bg-ink-display"
    : "text-ink-secondary hover:bg-white/[0.04] hover:text-ink-display"
  }`;

const docsNavItemClass = ({ isActive }: { isActive: boolean }) =>
  `relative flex h-9 items-center justify-center gap-2.5 px-2 text-[14px] transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-white focus-visible:outline-offset-1 md:justify-start md:px-4 ${isActive
    ? "font-medium text-white before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[2px] before:bg-white"
    : "text-[#8f8f8f] hover:text-white"
  }`;

const AMBIENT_VIDEO_URL =
  "https://assets.21st.dev/42nd/studio/e7a55714bccaf7e89812e8793442a0b795a2a041a01051a4490ef5392799b56d/assets/glass.mp4";

function SidebarAccountFooter({
  docsMode = false,
  onLogout,
}: {
  docsMode?: boolean;
  onLogout: () => void;
}) {
  const { user } = useAuth();
  if (!user) return null;

  return (
    <div
      className={`p-2 md:p-3 ${
        docsMode ? "border-t border-white/[0.12]" : "border-t border-hairline"
      }`}
    >
      <Link
        to="/usage"
        title="View token usage dashboard"
        className={`flex h-8 w-full items-center justify-center gap-2 rounded-ui-sm border px-2 font-mono text-xs tabular-nums transition-[background-color,border-color,color] duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 md:justify-between md:px-2.5 ${
          docsMode
            ? "border-white/[0.12] bg-[#0a0a0a] text-[#d4d4d8] hover:border-white/[0.26] hover:text-white focus-visible:outline-white"
            : "border-hairline bg-white/[0.03] text-ink-body hover:border-hairline-strong hover:bg-white/[0.06] hover:text-ink-display focus-visible:outline-focus-cyan"
        }`}
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <Coins
            className="h-4 w-4 shrink-0 text-ink-muted"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="sr-only truncate md:not-sr-only">
            {user.token_balance.toLocaleString()}
          </span>
        </span>
        <span className="hidden shrink-0 font-sans text-[11px] text-ink-muted md:inline">
          tokens
        </span>
      </Link>

      <div className="mt-2 flex flex-col items-center gap-1 md:flex-row md:items-center md:justify-between">
        <Link
          to="/settings"
          aria-label="Account settings"
          title={user.name}
          className={`flex h-8 w-full min-w-0 flex-1 items-center justify-center gap-2 rounded-ui-sm px-1.5 text-ink-secondary transition-colors duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 md:justify-start md:px-2 ${
            docsMode
              ? "hover:bg-white/[0.06] hover:text-white focus-visible:outline-white"
              : "hover:bg-white/[0.04] hover:text-ink-display focus-visible:outline-focus-cyan"
          }`}
        >
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-ui-sm border border-hairline bg-white/[0.05] text-xs font-medium text-ink-display">
            {getInitials(user.name)}
          </span>
          <span className="hidden truncate text-xs font-medium text-ink-body md:inline">
            {user.name}
          </span>
        </Link>

        <button
          type="button"
          onClick={onLogout}
          title="Sign out"
          aria-label="Sign out"
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-ui-sm text-ink-muted transition-colors duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 ${
            docsMode
              ? "hover:bg-white/[0.06] hover:text-white focus-visible:outline-white"
              : "hover:bg-white/[0.06] hover:text-ink-display focus-visible:outline-focus-cyan"
          }`}
        >
          <LogOut className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function WorkspaceAmbientBackdrop() {
  return (
    <div className="workspace-ambient" aria-hidden="true">
      <video
        src={AMBIENT_VIDEO_URL}
        autoPlay
        muted
        loop
        playsInline
        className="workspace-ambient-video"
      />
      <div className="workspace-ambient-crt" />
    </div>
  );
}

function WorkspaceGridLines() {
  return (
    <div className="workspace-grid-lines" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}

export function GlobalShell({ children }: AppShellProps) {
  const { logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate("/login");
  }

  return (
    <div className="relative flex min-h-screen bg-layer-0 text-ink-body">
      <WorkspaceAmbientBackdrop />
      <aside
        aria-label="Workspace sidebar"
        className="sticky top-0 z-30 flex h-screen w-14 shrink-0 flex-col overflow-y-auto border-r border-hairline bg-black/65 backdrop-blur-md md:w-60"
      >
        <div className="flex h-14 shrink-0 items-center justify-center border-b border-hairline px-2 md:justify-start md:px-4">
          <Link
            to="/"
            title="Chronodoc"
            className="inline-flex items-center gap-2 text-base font-medium leading-none tracking-[-0.02em] text-ink-display focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-4"
          >
            <ChronodocMark className="h-5 w-5 shrink-0" />
            <span className="sr-only md:not-sr-only">Chronodoc</span>
          </Link>
        </div>

        <nav className="flex-1 space-y-1 px-2 py-6 md:px-3" aria-label="Primary">
          <p className="hidden px-3 pb-2 text-xs font-normal text-ink-muted md:block">
            Workspace
          </p>
          <NavLink to="/projects" title="Projects" className={navItemClass}>
            <FolderKanban className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="sr-only md:not-sr-only">Projects</span>
          </NavLink>
          <NavLink to="/usage" title="Usage" className={navItemClass}>
            <BarChart3 className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="sr-only md:not-sr-only">Usage</span>
          </NavLink>
          <NavLink to="/settings" title="Account" className={navItemClass}>
            <User className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="sr-only md:not-sr-only">Account</span>
          </NavLink>
        </nav>

        <SidebarAccountFooter onLogout={handleLogout} />
      </aside>

      <div className="relative flex min-w-0 flex-1 flex-col">
        <main className="relative min-w-0 flex-1 bg-transparent">
          <WorkspaceGridLines />
          <div className="relative min-w-0">{children ?? <Outlet />}</div>
        </main>
      </div>
    </div>
  );
}

export interface ProjectShellProps {
  searchModal?: (props: {
    projectId: string;
    open: boolean;
    onClose: () => void;
  }) => ReactNode;
}

export function ProjectShell({ searchModal }: ProjectShellProps) {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const isDocsRoute = Boolean(useMatch("/projects/:projectId/docs/*"));
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [searchOpen, setSearchOpen] = useState(false);

  const projectQuery = useQuery({
    queryKey: queryKeys.project(projectId),
    queryFn: () => getProject(projectId),
    enabled: Boolean(projectId),
  });

  const projectsQuery = useQuery({
    queryKey: queryKeys.projects,
    queryFn: listProjects,
  });

  const pendingQuery = useQuery({
    queryKey: queryKeys.pendingUpdates(projectId, "pending"),
    queryFn: () => listPendingUpdates(projectId, "pending"),
    enabled: Boolean(projectId),
  });

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  const pendingCount = pendingQuery.data?.length ?? 0;
  const project = projectQuery.data;

  async function handleLogout() {
    await logout();
    navigate("/login");
  }

  const activeNavClass = isDocsRoute ? docsNavItemClass : navItemClass;

  return (
    <div
      className={`relative flex min-h-screen text-ink-body ${isDocsRoute ? "bg-black" : "bg-layer-0"
        }`}
    >
      {!isDocsRoute && <WorkspaceAmbientBackdrop />}
      <aside
        aria-label="Project sidebar"
        className={`sticky top-0 z-30 flex h-screen w-14 shrink-0 flex-col overflow-y-auto ${isDocsRoute
          ? "border-r border-white/[0.12] bg-black md:w-52"
          : "border-r border-hairline bg-black/65 backdrop-blur-md md:w-60"
          }`}
      >
        <div
          className={`flex h-14 shrink-0 items-center justify-center px-2 md:justify-start md:px-4 ${isDocsRoute ? "border-b border-white/[0.12]" : "border-b border-hairline"
            }`}
        >
          <Link
            to="/"
            title="Chronodoc"
            className="inline-flex items-center gap-2 text-base font-medium leading-none tracking-[-0.02em] text-ink-display focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-4"
          >
            <ChronodocMark className="h-5 w-5 shrink-0" />
            <span className="sr-only md:not-sr-only">Chronodoc</span>
          </Link>
        </div>

        <div
          className={`hidden px-3 py-3 md:block ${isDocsRoute ? "border-b border-white/[0.12]" : "border-b border-hairline-subtle"
            }`}
        >
          <label htmlFor="project-switcher" className="sr-only">
            Switch project
          </label>
          <div className="relative">
            <select
              id="project-switcher"
              value={projectId}
              onChange={(e) => {
                const nextId = e.target.value;
                if (nextId === "__all__") {
                  navigate("/projects");
                } else {
                  navigate(`/projects/${nextId}/docs`);
                }
              }}
              className={`h-8 w-full appearance-none rounded-ui-sm border pl-2.5 pr-7 text-xs font-medium text-ink-display transition-[border-color] duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 ${isDocsRoute
                ? "border-white/[0.14] bg-[#0a0a0a] hover:border-white/[0.28] focus:border-white/[0.4] focus-visible:outline-white"
                : "border-hairline bg-layer-3 hover:border-hairline-strong focus:border-hairline-emphasis focus-visible:outline-focus-cyan"
                }`}
            >
              {projectsQuery.data?.map((item) => (
                <option key={item.id} value={item.id} className="bg-layer-3 text-ink-display">
                  {item.name}
                </option>
              )) ?? (
                  <option value={projectId} className="bg-layer-3 text-ink-display">
                    {project?.name ?? "Project"}
                  </option>
                )}
              <option value="__all__" className="bg-layer-3 text-ink-secondary">
                All projects
              </option>
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
              strokeWidth={1.5}
            />
          </div>
          {project && (
            <div className="mt-2.5 flex items-center justify-between gap-2 px-0.5">
              <Badge tone={isDocsRoute ? "neutral" : project.role === "owner" ? "green" : "neutral"}>
                {project.role}
              </Badge>
              <span className="truncate font-mono text-[11px] text-ink-muted">
                {project.default_branch}
              </span>
            </div>
          )}
        </div>

        {searchModal && (
          <div className="px-2 pt-3 md:px-3">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Search docs"
              title="Search docs (Ctrl+K)"
              className={`flex h-8 w-full items-center justify-center rounded-ui-sm border px-2 text-xs transition-[background-color,border-color,color] duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 md:justify-between md:px-2.5 ${
                isDocsRoute
                  ? "border-white/[0.14] bg-[#0c0c0c] text-[#8f8f8f] hover:border-white/[0.28] hover:text-white focus-visible:outline-white"
                  : "border-hairline bg-white/[0.03] text-ink-muted hover:border-hairline-strong hover:bg-white/[0.06] hover:text-ink-display focus-visible:outline-focus-cyan"
              }`}
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span className="hidden truncate md:inline">Search docs</span>
              </span>
              <kbd className="hidden shrink-0 rounded-[2px] border border-hairline bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary md:inline">
                Ctrl K
              </kbd>
            </button>
          </div>
        )}

        <nav
          className={isDocsRoute ? "flex-1 space-y-0.5 py-4" : "flex-1 space-y-1 px-2 py-6 md:px-3"}
          aria-label="Project navigation"
        >
          <p
            className={
              isDocsRoute
                ? "hidden px-4 pb-2 text-[13px] font-semibold text-white md:block"
                : "hidden px-3 pb-2 text-xs font-normal text-ink-muted md:block"
            }
          >
            Project
          </p>
          <NavLink
            to={`/projects/${projectId}/docs`}
            title="Docs"
            className={activeNavClass}
          >
            <FileText className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="sr-only md:not-sr-only">Docs</span>
          </NavLink>

          <NavLink
            to={`/projects/${projectId}/updates`}
            title="Pending updates"
            className={({ isActive }) =>
              `${activeNavClass({ isActive })} md:justify-between`
            }
          >
            <span className="flex min-w-0 items-center gap-2">
              <GitPullRequestDraft className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span className="sr-only truncate md:not-sr-only">Pending updates</span>
            </span>
            {pendingCount > 0 && (
              <>
                <span
                  className={`absolute right-2 top-2 h-1.5 w-1.5 rounded-full md:hidden ${isDocsRoute ? "bg-white" : "bg-accent-teal-solid"
                    }`}
                  aria-hidden="true"
                />
                <span
                  className={`hidden min-w-5 items-center justify-center rounded-ui-sm border px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none tabular-nums md:inline-flex ${isDocsRoute
                    ? "border-white/[0.2] bg-white/[0.08] text-white"
                    : "border-accent-teal-border bg-accent-teal-bg text-accent-teal-fg"
                    }`}
                  aria-label={`${pendingCount} pending updates`}
                >
                  {pendingCount}
                </span>
              </>
            )}
          </NavLink>

          <NavLink
            to={`/projects/${projectId}/jobs`}
            title="Jobs"
            className={activeNavClass}
          >
            <Activity className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="sr-only md:not-sr-only">Jobs</span>
          </NavLink>

          <NavLink
            to={`/projects/${projectId}/settings`}
            title="Settings"
            className={activeNavClass}
          >
            <Settings className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="sr-only md:not-sr-only">Settings</span>
          </NavLink>
        </nav>

        <div
          className={`p-2 ${
            isDocsRoute ? "border-t border-white/[0.12] md:px-0 md:py-2" : "border-t border-hairline md:p-3"
          }`}
        >
          <NavLink
            to="/projects"
            end
            title="All projects"
            className={`flex h-9 items-center justify-center gap-2 text-[13px] transition-colors duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 md:justify-start ${isDocsRoute
              ? "px-2 text-[#8f8f8f] hover:text-white focus-visible:outline-white md:px-4"
              : "rounded-ui-sm px-2 text-sm text-ink-secondary hover:bg-white/[0.04] hover:text-ink-display focus-visible:outline-focus-cyan md:px-3"
              }`}
          >
            <FolderKanban className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="sr-only md:not-sr-only">All projects</span>
          </NavLink>
        </div>

        <SidebarAccountFooter docsMode={isDocsRoute} onLogout={handleLogout} />
      </aside>

      <div className="relative flex min-w-0 flex-1 flex-col">
        <main
          className={`relative min-w-0 flex-1 ${isDocsRoute ? "bg-black" : "bg-transparent"
            }`}
        >
          {!isDocsRoute && <WorkspaceGridLines />}
          <div className="relative min-w-0">
            {projectQuery.isLoading ? (
              <Spinner label="Loading project" />
            ) : projectQuery.isError ? (
              <div className="p-6">
                <AlertBanner tone="error" title="Could not load project">
                  <p>{projectQuery.error.message}</p>
                  <div className="mt-3">
                    <Button size="sm" onClick={() => navigate("/projects")}>
                      Back to projects
                    </Button>
                  </div>
                </AlertBanner>
              </div>
            ) : project ? (
              <Outlet context={{ project }} />
            ) : null}
          </div>
        </main>
      </div>

      {searchModal?.({
        projectId,
        open: searchOpen,
        onClose: () => setSearchOpen(false),
      })}
    </div>
  );
}
