import type { PendingUpdateStatus, SyncMode } from "./types";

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
};
