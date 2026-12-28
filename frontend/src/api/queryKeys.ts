import type { PendingUpdateStatus, SyncMode, UsageActionGroup } from "./types";

export const queryKeys = {
  me: ["me"] as const,
  projects: ["projects"] as const,
  project: (projectId: string) => ["projects", projectId] as const,
  collaborators: (projectId: string) =>
    ["projects", projectId, "collaborators"] as const,
  documents: (projectId: string) => ["projects", projectId, "documents"] as const,
  document: (projectId: string, docId: string) =>
    ["projects", projectId, "documents", docId] as const,
  revisions: (projectId: string, sectionId: string) =>
    ["projects", projectId, "sections", sectionId, "revisions"] as const,
  pendingUpdatesAll: (projectId: string) =>
    ["projects", projectId, "pending-updates"] as const,
  pendingUpdates: (projectId: string, status: PendingUpdateStatus | "all") =>
    ["projects", projectId, "pending-updates", status] as const,
  jobs: (projectId: string) => ["projects", projectId, "jobs"] as const,
  job: (projectId: string, jobId: string) =>
    ["projects", projectId, "jobs", jobId] as const,
  search: (projectId: string, q: string, syncMode?: SyncMode | null) =>
    ["projects", projectId, "search", q, syncMode ?? "all"] as const,
  usageAll: ["usage"] as const,
  usageSummary: (days: number) => ["usage", "summary", days] as const,
  usageActivity: (params: {
    project_id?: string;
    action?: UsageActionGroup;
    limit?: number;
    offset?: number;
  }) =>
    [
      "usage",
      "activity",
      params.project_id ?? "all",
      params.action ?? "all",
      params.limit ?? 20,
      params.offset ?? 0,
    ] as const,
};
