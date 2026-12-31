import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useMatch, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  BarChart3,
  Coins,
  FileText,
  FolderKanban,
  GitPullRequestDraft,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  User,
} from "lucide-react";
import {
  getProject,
  listPendingUpdates,
} from "../api/client";
import { queryKeys } from "../api/queryKeys";
import { useAuth } from "../auth/AuthContext";
import { getInitials } from "../lib/rbac";
import { ChronodocMark } from "./ChronodocMark";
import { AlertBanner, Button, Spinner } from "./ui";

interface AppShellProps {
  searchTrigger?: ReactNode;
  children?: ReactNode;
}

const SIDEBAR_STORAGE_KEY = "chronodoc.sidebar.collapsed";

function useSidebarCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors (private browsing, quota, etc.)
      }
      return next;
    });
  }

  return [collapsed, toggleCollapsed];
}

function getNavItemClass(collapsed: boolean) {
  return ({ isActive }: { isActive: boolean }) =>
    `relative flex h-9 items-center gap-3 rounded-lg border text-sm transition-colors duration-[150ms] ease-signature focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1 ${collapsed ? "justify-center px-0" : "justify-center px-0 md:justify-start md:px-2"
    } ${isActive
      ? "border-white/[0.08] bg-white/[0.08] font-medium text-white"
      : "border-transparent text-slate-400 hover:bg-white/[0.05] hover:text-white"
    }`;
}

function SidebarHeader({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className={`flex h-14 shrink-0 items-center border-b border-white/[0.08] px-2 ${collapsed ? "justify-center" : "justify-center md:justify-between md:px-3"
        }`}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={onToggle}
          aria-label="Expand sidebar"
          aria-expanded={false}
          title="Expand sidebar"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors duration-[150ms] ease-signature hover:bg-white/[0.06] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1"
        >
          <PanelLeftOpen
            className="h-4 w-4"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </button>
      ) : (
        <>
          <Link
            to="/"
            title="ChronoDocs"
            className="inline-flex h-8 min-w-0 items-center rounded-lg px-1.5 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
          >
            <ChronodocMark className="h-6 w-6 shrink-0 object-cover object-left md:h-6 md:w-auto md:object-contain" />
          </Link>

          <button
            type="button"
            onClick={onToggle}
            aria-label="Collapse sidebar"
            aria-expanded={true}
            title="Collapse sidebar"
            className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors duration-[150ms] ease-signature hover:bg-white/[0.06] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1 md:inline-flex"
          >
            <PanelLeftClose
              className="h-4 w-4"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </button>
        </>
      )}
    </div>
  );
}

const AMBIENT_VIDEO_URL =
  "https://assets.21st.dev/42nd/studio/e7a55714bccaf7e89812e8793442a0b795a2a041a01051a4490ef5392799b56d/assets/glass.mp4";

function SidebarAccountFooter({
  collapsed,
  onLogout,
}: {
  collapsed: boolean;
  onLogout: () => void;
}) {
  const { user } = useAuth();
  if (!user) return null;

  return (
    <div
      className={`border-t border-white/[0.08] ${collapsed ? "p-2" : "p-2 md:p-3"
        }`}
    >
      <Link
        to="/usage"
        title="View token usage dashboard"
        className={`flex h-9 w-full items-center rounded-lg text-xs text-slate-300 transition-colors duration-[150ms] ease-signature hover:bg-white/[0.05] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1 ${collapsed
          ? "justify-center px-0"
          : "justify-center px-0 md:justify-between md:px-2"
          }`}
      >
        <span className="inline-flex min-w-0 items-center gap-3">
          <Coins
            className="h-4 w-4 shrink-0 text-slate-400"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span
            className={`truncate font-mono font-medium text-white tabular-nums ${collapsed ? "sr-only" : "sr-only md:not-sr-only"
              }`}
          >
            {user.token_balance.toLocaleString()}
          </span>
        </span>
        {!collapsed && (
          <span className="hidden shrink-0 text-xs text-slate-500 md:inline">
            tokens
          </span>
        )}
      </Link>

      <div
        className={`mt-1 flex flex-col items-center gap-1 ${collapsed ? "" : "md:flex-row md:items-center md:justify-between"
          }`}
      >
        <Link
          to="/settings"
          aria-label="Account settings"
          title={user.name}
          className={`flex h-9 w-full min-w-0 flex-1 items-center gap-3 rounded-lg text-slate-300 transition-colors duration-[150ms] ease-signature hover:bg-white/[0.05] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1 ${collapsed
            ? "justify-center px-0"
            : "justify-center px-0 md:justify-start md:px-2"
            }`}
        >
          <span className="-mx-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-white/[0.12] bg-white/[0.06] text-[10px] font-medium text-white">
            {getInitials(user.name)}
          </span>
          <span
            className={`truncate text-xs font-medium text-slate-200 ${collapsed ? "hidden" : "hidden md:inline"
              }`}
          >
            {user.name}
          </span>
        </Link>

        <button
          type="button"
          onClick={onLogout}
          title="Sign out"
          aria-label="Sign out"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors duration-[150ms] ease-signature hover:bg-white/[0.06] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1"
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
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const navItemClass = getNavItemClass(collapsed);

  async function handleLogout() {
    await logout();
    navigate("/login");
  }

  return (
    <div className="relative flex min-h-screen bg-layer-0 text-ink-body">
      <WorkspaceAmbientBackdrop />
      <aside
        aria-label="Workspace sidebar"
        className={`workspace-sidebar sticky top-0 z-30 flex h-screen shrink-0 flex-col overflow-y-auto ${collapsed ? "w-14" : "w-14 md:w-60"
          }`}
      >
        <SidebarHeader collapsed={collapsed} onToggle={toggleCollapsed} />

        <nav
          className={`flex-1 space-y-1 py-4 ${collapsed ? "px-2" : "px-2 md:px-3"
            }`}
          aria-label="Primary"
        >
          {!collapsed && (
            <p className="hidden px-2 pb-2 pt-2 text-xs font-medium text-slate-500 md:block">
              Workspace
            </p>
          )}
          <NavLink to="/projects" title="Projects" className={navItemClass}>
            <FolderKanban
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "sr-only md:not-sr-only"}>
              Projects
            </span>
          </NavLink>
          <NavLink to="/usage" title="Usage" className={navItemClass}>
            <BarChart3
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "sr-only md:not-sr-only"}>
              Usage
            </span>
          </NavLink>
          <NavLink to="/settings" title="Account" className={navItemClass}>
            <User
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "sr-only md:not-sr-only"}>
              Account
            </span>
          </NavLink>
        </nav>

        <SidebarAccountFooter collapsed={collapsed} onLogout={handleLogout} />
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
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const navItemClass = getNavItemClass(collapsed);

  const projectQuery = useQuery({
    queryKey: queryKeys.project(projectId),
    queryFn: () => getProject(projectId),
    enabled: Boolean(projectId),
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

  return (
    <div
      className={`relative flex min-h-screen text-ink-body ${isDocsRoute ? "bg-black" : "bg-layer-0"
        }`}
    >
      {!isDocsRoute && <WorkspaceAmbientBackdrop />}
      <aside
        aria-label="Project sidebar"
        className={`sticky top-0 z-30 flex h-screen shrink-0 flex-col overflow-y-auto ${collapsed ? "w-14" : "w-14 md:w-60"
          } ${isDocsRoute ? "workspace-sidebar-docs" : "workspace-sidebar"}`}
      >
        <SidebarHeader collapsed={collapsed} onToggle={toggleCollapsed} />

        <nav
          className={`flex-1 space-y-1 py-4 ${collapsed ? "px-2" : "px-2 md:px-3"
            }`}
          aria-label="Project navigation"
        >
          {!collapsed && (
            <p className="hidden px-2 pb-2 pt-2 text-xs font-medium text-slate-500 md:block">
              Project
            </p>
          )}
          <NavLink
            to={`/projects/${projectId}/docs`}
            title="Docs"
            className={navItemClass}
          >
            <FileText
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "sr-only md:not-sr-only"}>
              Docs
            </span>
          </NavLink>

          <NavLink
            to={`/projects/${projectId}/updates`}
            title="Pending updates"
            className={({ isActive }) =>
              `${navItemClass({ isActive })} ${collapsed ? "" : "md:justify-between"
              }`
            }
          >
            <span className="flex min-w-0 items-center gap-3">
              <GitPullRequestDraft
                className="h-4 w-4 shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span
                className={
                  collapsed ? "sr-only" : "sr-only truncate md:not-sr-only"
                }
              >
                Pending updates
              </span>
            </span>
            {pendingCount > 0 && (
              <>
                <span
                  className={`absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-sky-400 ${collapsed ? "" : "md:hidden"
                    }`}
                  aria-hidden="true"
                />
                {!collapsed && (
                  <span
                    className="hidden font-mono text-xs font-medium text-sky-300 tabular-nums md:inline"
                    aria-label={`${pendingCount} pending updates`}
                  >
                    {pendingCount}
                  </span>
                )}
              </>
            )}
          </NavLink>

          <NavLink
            to={`/projects/${projectId}/jobs`}
            title="Jobs"
            className={navItemClass}
          >
            <Activity
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "sr-only md:not-sr-only"}>
              Jobs
            </span>
          </NavLink>

          <NavLink
            to={`/projects/${projectId}/settings`}
            title="Settings"
            className={navItemClass}
          >
            <Settings
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "sr-only md:not-sr-only"}>
              Settings
            </span>
          </NavLink>
        </nav>

        <div
          className={`border-t border-white/[0.08] py-2 ${collapsed ? "px-2" : "px-2 md:px-3"
            }`}
        >
          <NavLink
            to="/projects"
            end
            title="All projects"
            className={`flex h-9 items-center gap-3 rounded-lg border border-transparent text-sm text-slate-400 transition-colors duration-[150ms] ease-signature hover:bg-white/[0.05] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-1 ${collapsed
              ? "justify-center px-0"
              : "justify-center px-0 md:justify-start md:px-2"
              }`}
          >
            <FolderKanban
              className="h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "sr-only md:not-sr-only"}>
              All projects
            </span>
          </NavLink>
        </div>

        <SidebarAccountFooter collapsed={collapsed} onLogout={handleLogout} />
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
