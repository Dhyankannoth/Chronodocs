import { BrowserRouter, Navigate, Outlet, Route, Routes, useOutletContext } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProjectOut } from "./api/types";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { GlobalShell, ProjectShell } from "./components/AppShell";
import { AlertBanner, Spinner } from "./components/ui";
import { AccountSettingsPage, LoginPage } from "./features/auth";
import { LandingPage } from "./pages/LandingPage";
import { DocumentsWorkspace } from "./features/documents";
import {
  GenerateDocsButton,
  JobsPage,
  RegenerateSectionButton,
} from "./features/generation";
import { ProjectSettingsPage, ProjectsPage } from "./features/projects";
import { ReindexCard, SearchModal } from "./features/search";
import { PendingUpdatesPage } from "./features/updates";
import { UsageDashboardPage } from "./features/usage";
import { WebhookSettingsPanel } from "./features/webhooks";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

function RequireAuth() {
  const { user, isLoading, error } = useAuth();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-layer-0 text-ink-body">
        <Spinner label="Checking session" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-layer-0 p-6 text-ink-body">
        <div className="w-full max-w-md">
          <AlertBanner tone="error" title="Could not reach Chronodoc API">
            {error.message}
          </AlertBanner>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return <Outlet />;
}

function DocumentsRoute() {
  return (
    <DocumentsWorkspace
      generateBanner={(project: ProjectOut) => <GenerateDocsButton project={project} />}
      regenerateButton={(project: ProjectOut, section) => (
        <RegenerateSectionButton project={project} section={section} />
      )}
    />
  );
}

function ProjectSettingsRoute() {
  const { project } = useOutletContext<{ project: ProjectOut }>();
  return (
    <ProjectSettingsPage
      webhookPanel={(p: ProjectOut) => <WebhookSettingsPanel project={p ?? project} />}
      reindexPanel={(p: ProjectOut) => <ReindexCard project={p ?? project} />}
    />
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<LoginPage />} />

            <Route element={<RequireAuth />}>
              <Route element={<GlobalShell />}>
                <Route path="/projects" element={<ProjectsPage />} />
                <Route path="/usage" element={<UsageDashboardPage />} />
                <Route path="/settings" element={<AccountSettingsPage />} />
              </Route>

              <Route
                path="/projects/:projectId"
                element={
                  <ProjectShell
                    searchModal={(props) => <SearchModal {...props} />}
                  />
                }
              >
                <Route index element={<Navigate to="docs" replace />} />
                <Route path="docs" element={<DocumentsRoute />} />
                <Route path="docs/:docId" element={<DocumentsRoute />} />
                <Route path="updates" element={<PendingUpdatesPage />} />
                <Route path="jobs" element={<JobsPage />} />
                <Route path="settings" element={<ProjectSettingsRoute />} />
              </Route>
            </Route>

            <Route path="*" element={<Navigate to="/projects" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
