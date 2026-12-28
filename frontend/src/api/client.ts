import type {
  CollaboratorOut,
  CollaboratorRoleUpdate,
  ConflictDetail,
  DocumentCreate,
  DocumentListItem,
  DocumentOut,
  DocumentUpdate,
  DocumentWithSectionsOut,
  GenerationAcceptedOut,
  GenerationJobOut,
  OAuthProviderName,
  OwnershipTransferRequest,
  PendingUpdateOut,
  PendingUpdateStatus,
  ProjectCreate,
  ProjectListItem,
  ProjectOut,
  ProjectUpdate,
  ReindexAcceptedOut,
  RepoInspectOut,
  RepoInspectRequest,
  RevisionOut,
  SearchHitOut,
  SectionCreate,
  SectionOut,
  SectionUpdate,
  SyncMode,
  UsageActionGroup,
  UsageActivityPageOut,
  UsageSummaryOut,
  UserProfile,
  WebhookSecretOut,
} from "./types";

export const API_URL = (
  import.meta.env.VITE_API_URL ?? "http://localhost:8000"
).replace(/\/$/, "");

function isConflictDetail(value: unknown): value is ConflictDetail {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.message === "string" &&
    typeof obj.current_version === "number" &&
    typeof obj.current_content === "string"
  );
}

function extractErrorMessage(detail: unknown, status: number): string {
  if (typeof detail === "string" && detail.trim()) return detail;
  if (isConflictDetail(detail)) return detail.message;
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0];
    if (first && typeof first === "object" && "msg" in first) {
      return String((first as { msg: unknown }).msg);
    }
  }
  return `Request failed (${status})`;
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;
  readonly conflict: ConflictDetail | null;

  constructor(status: number, detail: unknown) {
    super(extractErrorMessage(detail, status));
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.conflict =
      status === 409 && isConflictDetail(detail) ? detail : null;
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  const isFormData = init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  if (!response.ok) {
    let detail: unknown = undefined;
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      try {
        const body = (await response.json()) as { detail?: unknown };
        detail = body.detail ?? body;
      } catch {
        detail = undefined;
      }
    } else {
      try {
        const text = await response.text();
        if (text.trim()) detail = text;
      } catch {
        detail = undefined;
      }
    }
    throw new ApiError(response.status, detail);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

// Auth
export function getMe(): Promise<UserProfile> {
  return request<UserProfile>("/auth/me");
}

export function logout(): Promise<void> {
  return request<void>("/auth/logout", { method: "POST" });
}

export function getOAuthLoginUrl(provider: OAuthProviderName): string {
  return `${API_URL}/auth/${provider}/login`;
}

export function getOAuthLinkUrl(
  provider: OAuthProviderName,
  nextPath?: string,
): string {
  const base = `${API_URL}/auth/${provider}/link`;
  if (!nextPath) return base;
  return `${base}?next=${encodeURIComponent(nextPath)}`;
}

// Projects
export function listProjects(): Promise<ProjectListItem[]> {
  return request<ProjectListItem[]>("/projects");
}

export function inspectRepo(
  payload: RepoInspectRequest,
): Promise<RepoInspectOut> {
  return request<RepoInspectOut>("/projects/inspect-repo", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createProject(payload: ProjectCreate): Promise<ProjectOut> {
  return request<ProjectOut>("/projects", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getProject(projectId: string): Promise<ProjectOut> {
  return request<ProjectOut>(`/projects/${projectId}`);
}

export function updateProject(
  projectId: string,
  payload: ProjectUpdate,
): Promise<ProjectOut> {
  return request<ProjectOut>(`/projects/${projectId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteProject(projectId: string): Promise<void> {
  return request<void>(`/projects/${projectId}`, { method: "DELETE" });
}

// Collaborators
export function listCollaborators(
  projectId: string,
): Promise<CollaboratorOut[]> {
  return request<CollaboratorOut[]>(`/projects/${projectId}/collaborators`);
}

export function updateCollaboratorRole(
  projectId: string,
  userId: string,
  payload: CollaboratorRoleUpdate,
): Promise<CollaboratorOut> {
  return request<CollaboratorOut>(
    `/projects/${projectId}/collaborators/${userId}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function removeCollaborator(
  projectId: string,
  userId: string,
): Promise<void> {
  return request<void>(`/projects/${projectId}/collaborators/${userId}`, {
    method: "DELETE",
  });
}

export function transferOwnership(
  projectId: string,
  payload: OwnershipTransferRequest,
): Promise<CollaboratorOut> {
  return request<CollaboratorOut>(
    `/projects/${projectId}/transfer-ownership`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

// Documents & Sections
export function listDocuments(projectId: string): Promise<DocumentListItem[]> {
  return request<DocumentListItem[]>(`/projects/${projectId}/documents`);
}

export function createDocument(
  projectId: string,
  payload: DocumentCreate,
): Promise<DocumentOut> {
  return request<DocumentOut>(`/projects/${projectId}/documents`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function importDocuments(
  projectId: string,
  files: File[],
): Promise<DocumentWithSectionsOut[]> {
  const formData = new FormData();
  for (const file of files) {
    formData.append("files", file);
  }
  return request<DocumentWithSectionsOut[]>(
    `/projects/${projectId}/documents/import`,
    {
      method: "POST",
      body: formData,
    },
  );
}

export function importDocumentsFromGitHub(
  projectId: string,
): Promise<DocumentWithSectionsOut[]> {
  return request<DocumentWithSectionsOut[]>(
    `/projects/${projectId}/documents/import-from-github`,
    {
      method: "POST",
    },
  );
}

export function getDocument(
  projectId: string,
  docId: string,
): Promise<DocumentWithSectionsOut> {
  return request<DocumentWithSectionsOut>(
    `/projects/${projectId}/documents/${docId}`,
  );
}

export function updateDocument(
  projectId: string,
  docId: string,
  payload: DocumentUpdate,
): Promise<DocumentOut> {
  return request<DocumentOut>(`/projects/${projectId}/documents/${docId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteDocument(projectId: string, docId: string): Promise<void> {
  return request<void>(`/projects/${projectId}/documents/${docId}`, {
    method: "DELETE",
  });
}

export function createSection(
  projectId: string,
  docId: string,
  payload: SectionCreate,
): Promise<SectionOut> {
  return request<SectionOut>(
    `/projects/${projectId}/documents/${docId}/sections`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function updateSection(
  projectId: string,
  sectionId: string,
  payload: SectionUpdate,
): Promise<SectionOut> {
  return request<SectionOut>(`/projects/${projectId}/sections/${sectionId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteSection(
  projectId: string,
  sectionId: string,
): Promise<void> {
  return request<void>(`/projects/${projectId}/sections/${sectionId}`, {
    method: "DELETE",
  });
}

export function listRevisions(
  projectId: string,
  sectionId: string,
): Promise<RevisionOut[]> {
  return request<RevisionOut[]>(
    `/projects/${projectId}/sections/${sectionId}/revisions`,
  );
}

export function restoreRevision(
  projectId: string,
  sectionId: string,
  revisionId: string,
): Promise<SectionOut> {
  return request<SectionOut>(
    `/projects/${projectId}/sections/${sectionId}/revisions/${revisionId}/restore`,
    { method: "POST" },
  );
}

// Pending updates
export function listPendingUpdates(
  projectId: string,
  status?: PendingUpdateStatus | "all",
): Promise<PendingUpdateOut[]> {
  const params = new URLSearchParams();
  if (status && status !== "all") {
    params.set("status", status);
  } else if (status === "all") {
    params.set("status", "");
  }
  const qs = status === "all" ? "" : params.toString() ? `?${params.toString()}` : "";
  return request<PendingUpdateOut[]>(`/projects/${projectId}/pending-updates${qs}`);
}

export function approvePendingUpdate(
  projectId: string,
  updateId: string,
  force = false,
): Promise<PendingUpdateOut> {
  const qs = force ? "?force=true" : "";
  return request<PendingUpdateOut>(
    `/projects/${projectId}/pending-updates/${updateId}/approve${qs}`,
    { method: "POST" },
  );
}

export function rejectPendingUpdate(
  projectId: string,
  updateId: string,
): Promise<PendingUpdateOut> {
  return request<PendingUpdateOut>(
    `/projects/${projectId}/pending-updates/${updateId}/reject`,
    { method: "POST" },
  );
}

// RAG & Search
export interface SearchParams {
  q: string;
  limit?: number;
  sync_mode?: SyncMode | null;
  min_score?: number;
}

export function searchProject(
  projectId: string,
  params: SearchParams,
): Promise<SearchHitOut[]> {
  const sp = new URLSearchParams({ q: params.q });
  if (params.limit !== undefined) sp.set("limit", String(params.limit));
  if (params.sync_mode) sp.set("sync_mode", params.sync_mode);
  if (params.min_score !== undefined) sp.set("min_score", String(params.min_score));
  return request<SearchHitOut[]>(`/projects/${projectId}/search?${sp.toString()}`);
}

export function reindexProject(projectId: string): Promise<ReindexAcceptedOut> {
  return request<ReindexAcceptedOut>(`/projects/${projectId}/reindex`, {
    method: "POST",
  });
}

// Generation & Jobs
export function triggerGeneration(
  projectId: string,
): Promise<GenerationAcceptedOut> {
  return request<GenerationAcceptedOut>(`/projects/${projectId}/generate`, {
    method: "POST",
  });
}

export function listJobs(projectId: string): Promise<GenerationJobOut[]> {
  return request<GenerationJobOut[]>(`/projects/${projectId}/jobs`);
}

export function getJob(
  projectId: string,
  jobId: string,
): Promise<GenerationJobOut> {
  return request<GenerationJobOut>(`/projects/${projectId}/jobs/${jobId}`);
}

export function regenerateSection(
  projectId: string,
  sectionId: string,
): Promise<PendingUpdateOut> {
  return request<PendingUpdateOut>(
    `/projects/${projectId}/sections/${sectionId}/regenerate`,
    { method: "POST" },
  );
}

// Webhooks
export function rotateWebhookSecret(
  projectId: string,
): Promise<WebhookSecretOut> {
  return request<WebhookSecretOut>(`/projects/${projectId}/webhook-secret`, {
    method: "POST",
  });
}

export function getWebhookEndpointUrl(projectId: string): string {
  return `${API_URL}/webhooks/github/${projectId}`;
}

// Usage dashboard
export function getUsageSummary(days = 14): Promise<UsageSummaryOut> {
  return request<UsageSummaryOut>(`/usage/summary?days=${days}`);
}

export interface UsageActivityParams {
  project_id?: string;
  action?: UsageActionGroup;
  limit?: number;
  offset?: number;
}

export function listUsageActivity(
  params: UsageActivityParams = {},
): Promise<UsageActivityPageOut> {
  const sp = new URLSearchParams();
  if (params.project_id) sp.set("project_id", params.project_id);
  if (params.action) sp.set("action", params.action);
  if (params.limit !== undefined) sp.set("limit", String(params.limit));
  if (params.offset !== undefined) sp.set("offset", String(params.offset));
  const qs = sp.toString();
  return request<UsageActivityPageOut>(`/usage/activity${qs ? `?${qs}` : ""}`);
}
