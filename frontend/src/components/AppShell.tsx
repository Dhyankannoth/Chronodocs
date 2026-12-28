import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useNavigate, useParams } from "react-router-dom";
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
  Menu,
  Search,
  Settings,
  User,
  X,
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

export function TopAccountBar({
  onMenuClick,
  showMenuButton = false,
  centerSlot,
  rightSlot,
}: {
  onMenuClick?: () => void;
  showMenuButton?: boolean;
  centerSlot?: ReactNode;
  rightSlot?: ReactNode;
}) {
  const { user } = useAuth();
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 bg-stone-100 px-3 md:px-4">
      <div className="flex min-w-0 items-center gap-2">
        {showMenuButton && (
          <button
            type="button"
            onClick={onMenuClick}
            aria-label="Open navigation"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-600 hover:bg-stone-200/70 hover:text-zinc-900 md:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
          >
            <Menu className="h-4 w-4" strokeWidth={1.5} />
          </button>
        )}
        <Link
          to="/projects"
          className="inline-flex items-center gap-2 rounded-md px-1.5 py-1 text-sm font-semibold text-zinc-900 hover:bg-stone-200/60 md:hidden"
        >
          <ChronodocMark className="h-4 w-4" />
          <span>Chronodoc</span>
        </Link>
        {centerSlot}
      </div>

      <div className="flex items-center gap-2">
        {rightSlot}
        {user && (
          <>
            <Link
              to="/usage"
              className="inline-flex items-center gap-1.5 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 tabular-nums transition-colors hover:border-stone-300 hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
              title="View token usage dashboard"
            >
              <Coins className="h-3.5 w-3.5 text-zinc-500" strokeWidth={1.5} aria-hidden="true" />
              <span>{user.token_balance.toLocaleString()}</span>
              <span className="hidden text-zinc-500 sm:inline">tokens</span>
            </Link>
            <Link
              to="/settings"
              className="inline-flex h-8 items-center gap-2 rounded-lg px-2 text-sm text-zinc-700 transition-colors hover:bg-stone-200/70 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
              aria-label="Account settings"
            >
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-stone-200 text-xs font-medium text-zinc-800">
                {getInitials(user.name)}
              </span>
              <span className="hidden max-w-[120px] truncate text-xs font-medium sm:inline">
                {user.name}
              </span>
            </Link>
          </>
        )}
      </div>
    </header>
  );
}

export function GlobalShell({ children }: AppShellProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);

  async function handleLogout() {
    await logout();
    navigate("/login");
  }

  const navContent = (
    <div className="flex h-full flex-col">
      <div className="flex h-12 items-center justify-between px-4">
        <Link
          to="/projects"
          className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-900"
        >
          <ChronodocMark className="h-5 w-5" />
          <span>Chronodoc</span>
        </Link>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close navigation"
          className="rounded p-1 text-zinc-500 hover:bg-stone-200/70 md:hidden"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>

      <nav className="flex-1 space-y-0.5 px-2.5 py-2" aria-label="Primary">
        <NavLink
          to="/projects"
          onClick={() => setDrawerOpen(false)}
          className={({ isActive }) =>
            `flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
              isActive
                ? "bg-stone-200/80 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-stone-200/50 hover:text-zinc-900"
            }`
          }
        >
          <FolderKanban className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>Projects</span>
        </NavLink>
        <NavLink
          to="/usage"
          onClick={() => setDrawerOpen(false)}
          className={({ isActive }) =>
            `flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
              isActive
                ? "bg-stone-200/80 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-stone-200/50 hover:text-zinc-900"
            }`
          }
        >
          <BarChart3 className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>Usage</span>
        </NavLink>
        <NavLink
          to="/settings"
          onClick={() => setDrawerOpen(false)}
          className={({ isActive }) =>
            `flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
              isActive
                ? "bg-stone-200/80 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-stone-200/50 hover:text-zinc-900"
            }`
          }
        >
          <User className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>Account</span>
        </NavLink>
      </nav>

      {user && (
        <div className="border-t border-stone-200 p-2.5">
          <button
            type="button"
            onClick={handleLogout}
            className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm text-zinc-600 transition-colors hover:bg-stone-200/50 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
          >
            <LogOut className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span>Sign out</span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-screen bg-stone-100">
      <aside className="hidden w-60 shrink-0 flex-col bg-stone-100 md:flex">
        {navContent}
      </aside>

      {drawerOpen && (
        <div
          className="fixed inset-0 z-40 flex md:hidden"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="fixed inset-0 bg-zinc-900/30" onClick={() => setDrawerOpen(false)} />
          <aside className="relative z-50 flex w-60 max-w-[80vw] flex-col bg-stone-100">
            {navContent}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col md:pr-2 md:pb-2">
        <TopAccountBar
          showMenuButton
          onMenuClick={() => setDrawerOpen(true)}
        />
        <main className="min-w-0 flex-1 bg-white md:rounded-xl md:border md:border-stone-200">
          {children ?? <Outlet />}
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
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [drawerOpen, setDrawerOpen] = useState(false);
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

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex h-12 items-center justify-between px-4">
        <Link
          to="/projects"
          className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-900"
        >
          <ChronodocMark className="h-5 w-5" />
          <span>Chronodoc</span>
        </Link>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close navigation"
          className="rounded p-1 text-zinc-500 hover:bg-stone-200/70 md:hidden"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>

      <div className="px-2.5 pb-2">
        <label htmlFor="project-switcher" className="sr-only">
          Switch project
        </label>
        <div className="relative">
          <select
            id="project-switcher"
            value={projectId}
            onChange={(e) => {
              const nextId = e.target.value;
              setDrawerOpen(false);
              if (nextId === "__all__") {
                navigate("/projects");
              } else {
                navigate(`/projects/${nextId}/docs`);
              }
            }}
            className="h-8 w-full appearance-none rounded-lg border border-stone-200 bg-white pl-2.5 pr-7 text-xs font-medium text-zinc-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
          >
            {projectsQuery.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            )) ?? (
              <option value={projectId}>{project?.name ?? "Project"}</option>
            )}
            <option value="__all__">All projects</option>
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
            strokeWidth={1.5}
          />
        </div>
        {project && (
          <div className="mt-2 flex items-center justify-between px-1">
            <Badge tone={project.role === "owner" ? "teal" : "neutral"}>
              {project.role}
            </Badge>
            <span className="truncate font-mono text-xs text-zinc-500">
              {project.default_branch}
            </span>
          </div>
        )}
      </div>

      <nav className="flex-1 space-y-0.5 px-2.5 py-2" aria-label="Project navigation">
        <NavLink
          to={`/projects/${projectId}/docs`}
          onClick={() => setDrawerOpen(false)}
          className={({ isActive }) =>
            `flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
              isActive
                ? "bg-stone-200/80 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-stone-200/50 hover:text-zinc-900"
            }`
          }
        >
          <FileText className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>Docs</span>
        </NavLink>

        <NavLink
          to={`/projects/${projectId}/updates`}
          onClick={() => setDrawerOpen(false)}
          className={({ isActive }) =>
            `flex h-8 items-center justify-between gap-2 rounded-lg px-2.5 text-sm transition-colors ${
              isActive
                ? "bg-stone-200/80 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-stone-200/50 hover:text-zinc-900"
            }`
          }
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <GitPullRequestDraft className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="truncate">Pending updates</span>
          </span>
          {pendingCount > 0 && (
            <span
              className="inline-flex min-w-5 items-center justify-center rounded-full bg-teal-700 px-1.5 py-0.5 text-[11px] font-medium leading-none text-white tabular-nums"
              aria-label={`${pendingCount} pending updates`}
            >
              {pendingCount}
            </span>
          )}
        </NavLink>

        <NavLink
          to={`/projects/${projectId}/jobs`}
          onClick={() => setDrawerOpen(false)}
          className={({ isActive }) =>
            `flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
              isActive
                ? "bg-stone-200/80 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-stone-200/50 hover:text-zinc-900"
            }`
          }
        >
          <Activity className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>Jobs</span>
        </NavLink>

        <NavLink
          to={`/projects/${projectId}/settings`}
          onClick={() => setDrawerOpen(false)}
          className={({ isActive }) =>
            `flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
              isActive
                ? "bg-stone-200/80 font-medium text-zinc-900"
                : "text-zinc-600 hover:bg-stone-200/50 hover:text-zinc-900"
            }`
          }
        >
          <Settings className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>Settings</span>
        </NavLink>
      </nav>

      <div className="space-y-0.5 border-t border-stone-200 p-2.5">
        <NavLink
          to="/projects"
          end
          onClick={() => setDrawerOpen(false)}
          className="flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-sm text-zinc-600 transition-colors hover:bg-stone-200/50 hover:text-zinc-900"
        >
          <FolderKanban className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>All projects</span>
        </NavLink>
        <button
          type="button"
          onClick={handleLogout}
          className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm text-zinc-600 transition-colors hover:bg-stone-200/50 hover:text-zinc-900"
        >
          <LogOut className="h-4 w-4 shrink-0" strokeWidth={1.5} />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-stone-100">
      <aside className="hidden w-60 shrink-0 flex-col bg-stone-100 md:flex">
        {sidebarContent}
      </aside>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden" role="presentation">
          <div
            className="fixed inset-0 bg-zinc-900/30"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative z-50 flex w-60 max-w-[80vw] flex-col bg-stone-100">
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col md:pr-2 md:pb-2">
        <TopAccountBar
          showMenuButton
          onMenuClick={() => setDrawerOpen(true)}
          centerSlot={
            searchModal ? (
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="hidden h-8 w-64 items-center justify-between rounded-lg border border-stone-200 bg-white px-2.5 text-xs text-zinc-500 transition-colors hover:border-stone-300 hover:text-zinc-700 sm:inline-flex lg:w-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
              >
                <span className="inline-flex items-center gap-2">
                  <Search className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Search docs</span>
                </span>
                <kbd className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                  Ctrl K
                </kbd>
              </button>
            ) : null
          }
          rightSlot={
            searchModal ? (
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                aria-label="Search docs"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-200 bg-white text-zinc-600 hover:bg-stone-50 sm:hidden"
              >
                <Search className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            ) : null
          }
        />
        <main className="min-w-0 flex-1 bg-white md:rounded-xl md:border md:border-stone-200">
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
