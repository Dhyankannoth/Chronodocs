import { test as base, expect, type Page, type Route } from "@playwright/test";
import type {
  CollaboratorOut,
  ConflictDetail,
  DocumentListItem,
  DocumentOut,
  DocumentWithSectionsOut,
  GenerationJobOut,
  PendingUpdateOut,
  ProjectListItem,
  ProjectOut,
  ProjectRole,
  RevisionOut,
  SearchHitOut,
  SectionOut,
  SyncMode,
  UserProfile,
} from "../src/api/types";

export const API_ORIGIN = (
  process.env.VITE_API_URL ?? "http://localhost:8000"
).replace(/\/$/, "");

export const IDS = {
  user: "11111111-1111-1111-1111-111111111111",
  collab: "99999999-9999-9999-9999-999999999999",
  project1: "22222222-2222-2222-2222-222222222222",
  project2: "22222222-2222-2222-2222-222222222223",
  doc1: "33333333-3333-3333-3333-333333333333",
  section1: "44444444-4444-4444-4444-444444444444",
  section2: "55555555-5555-5555-5555-555555555555",
  update1: "66666666-6666-6666-6666-666666666666",
  job1: "77777777-7777-7777-7777-777777777777",
  rev1: "88888888-8888-8888-8888-888888888888",
  rev2: "88888888-8888-8888-8888-888888888889",
};

export interface MockApiOptions {
  authed?: boolean;
  role?: ProjectRole;
  projectCount?: number;
  docs?: DocumentWithSectionsOut[];
  sections?: SectionOut[];
  pendingUpdates?: PendingUpdateOut[];
  jobs?: GenerationJobOut[];
  tokenBalance?: number;
  linkedProviders?: string[];
  githubRepoUrl?: string | null;
  hasExistingRepoDocs?: boolean;
  repoDocFiles?: Array<{ path: string; content: string }>;
}

interface MockInternalState {
  authed: boolean;
  user: UserProfile;
  projects: ProjectOut[];
  collaboratorsByProject: Record<string, CollaboratorOut[]>;
  docsByProject: Record<string, DocumentWithSectionsOut[]>;
  revisionsBySection: Record<string, RevisionOut[]>;
  pendingUpdatesByProject: Record<string, PendingUpdateOut[]>;
  jobsByProject: Record<string, GenerationJobOut[]>;
  jobLastTransitionAt: Record<string, number>;
  seq: number;
  webhookCounter: number;
  repoDocFiles: Array<{ path: string; content: string }>;
  // Fault injections (one-shot unless specified)
  nextSectionConflict: Partial<ConflictDetail> | null;
  nextApproveConflict: Partial<ConflictDetail> | null;
  nextLowTokens: string | null;
  nextDeleteLimit: string | null;
  nextCreateCapError: string | null;
  // Call tracking
  lastSearchUrl: string | null;
  reindexCalls: number;
  approveForceCalls: number;
}

export interface MockApiController {
  state: MockInternalState;
  pageErrors: Error[];
  assertNoPageErrors: () => void;
  forceSectionConflict: (detail?: Partial<ConflictDetail>) => void;
  forceApproveConflict: (detail?: Partial<ConflictDetail>) => void;
  forceLowTokens: (message?: string) => void;
  forceDeleteLimit: (message?: string) => void;
  forceCreateProjectCap: (message?: string) => void;
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "untitled"
  );
}

function defaultSections(projectId: string, docId: string): SectionOut[] {
  return [
    {
      id: IDS.section1,
      document_id: docId,
      project_id: projectId,
      heading: "Authentication",
      heading_level: 2,
      position: 0,
      content:
        "Use `Authorization: Bearer <token>` on every API call.\n\nTokens expire after 24 hours and can be refreshed via `/auth/refresh`.",
      sync_mode: "auto",
      version: 2,
      updated_at: "2026-12-20T09:15:00Z",
    },
    {
      id: IDS.section2,
      document_id: docId,
      project_id: projectId,
      heading: "Rate limits",
      heading_level: 2,
      position: 1,
      content:
        "Standard accounts may issue **120 requests per minute**.\n\n| Plan | Burst | Sustained |\n| --- | --- | --- |\n| Standard | 30 req/s | 120 req/min |\n| Team | 100 req/s | 600 req/min |",
      sync_mode: "manual",
      version: 1,
      updated_at: "2026-12-21T11:00:00Z",
    },
  ];
}

function defaultDoc(projectId: string, sections?: SectionOut[]): DocumentWithSectionsOut {
  return {
    id: IDS.doc1,
    project_id: projectId,
    title: "API Reference",
    slug: "api-reference",
    created_at: "2026-12-02T12:00:00Z",
    sections: sections ?? defaultSections(projectId, IDS.doc1),
  };
}

function defaultPendingUpdate(
  section: SectionOut,
  overrides: Partial<PendingUpdateOut> = {},
): PendingUpdateOut {
  return {
    id: IDS.update1,
    section_id: section.id,
    document_id: section.document_id,
    section_heading: section.heading,
    base_version: section.version,
    current_version: section.version,
    current_content: section.content,
    sync_mode: section.sync_mode,
    proposed_content:
      "Use `Authorization: Bearer <token>` on every API call.\n\nTokens expire after 12 hours and support automatic refresh rotation.",
    commit_sha: "f1e2d3c4b5a6789012345678901234567890beef",
    status: "pending",
    reviewed_by: null,
    reviewed_at: null,
    created_at: "2026-12-24T16:45:00Z",
    ...overrides,
  };
}

function parseMultipartFiles(
  contentType: string,
  bodyBuffer: Buffer | null,
): Array<{ filename: string; content: string }> {
  if (!bodyBuffer) return [];
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) return [];
  const boundary = boundaryMatch[1] ?? boundaryMatch[2];
  const raw = bodyBuffer.toString("utf-8");
  const parts = raw.split(`--${boundary}`);
  const results: Array<{ filename: string; content: string }> = [];

  for (const part of parts) {
    if (!part || part === "--\r\n" || part === "--") continue;
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd === -1) continue;
    const headers = part.slice(0, headerEnd);
    const filenameMatch = headers.match(/filename="([^"]+)"/i);
    if (!filenameMatch) continue;
    let body = part.slice(headerEnd + 4);
    if (body.endsWith("\r\n")) {
      body = body.slice(0, -2);
    }
    results.push({ filename: filenameMatch[1], content: body });
  }
  return results;
}

function parseMarkdownIntoSections(
  markdown: string,
  projectId: string,
  docId: string,
  nextId: () => string,
): SectionOut[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const sections: Array<{ heading: string; level: number; lines: string[] }> = [];
  let current: { heading: string; level: number; lines: string[] } | null = null;

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (headingMatch) {
      if (current) sections.push(current);
      current = {
        heading: headingMatch[2],
        level: headingMatch[1].length,
        lines: [],
      };
    } else {
      if (!current) {
        current = { heading: "Overview", level: 2, lines: [] };
      }
      current.lines.push(line);
    }
  }
  if (current) sections.push(current);

  if (sections.length === 0) {
    sections.push({ heading: "Overview", level: 2, lines: [markdown] });
  }

  return sections.map((sec, idx) => ({
    id: nextId(),
    document_id: docId,
    project_id: projectId,
    heading: sec.heading,
    heading_level: sec.level,
    position: idx,
    content: sec.lines.join("\n").trim(),
    sync_mode: "auto",
    version: 1,
    updated_at: new Date().toISOString(),
  }));
}

function corsHeaders(route: Route): Record<string, string> {
  const origin = route.request().headers()["origin"] ?? "http://127.0.0.1:4173";
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
  };
}

async function fulfillJson(
  route: Route,
  status: number,
  body: unknown,
): Promise<void> {
  await route.fulfill({
    status,
    headers: {
      ...corsHeaders(route),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function fulfillEmpty(route: Route, status = 204): Promise<void> {
  await route.fulfill({
    status,
    headers: corsHeaders(route),
  });
}

export function attachPageErrorGuard(page: Page): {
  errors: Error[];
  assertNoPageErrors: () => void;
} {
  const errors: Error[] = [];
  page.on("pageerror", (err) => {
    errors.push(err);
  });
  return {
    errors,
    assertNoPageErrors: () => {
      expect(
        errors.map((e) => e.stack ?? e.message),
        "Expected zero uncaught pageerror exceptions",
      ).toEqual([]);
    },
  };
}

export async function setupMockApi(
  page: Page,
  options: MockApiOptions = {},
): Promise<MockApiController> {
  const { errors: pageErrors, assertNoPageErrors } = attachPageErrorGuard(page);

  const authed = options.authed ?? true;
  const role: ProjectRole = options.role ?? "owner";
  const projectCount = options.projectCount ?? 1;
  const githubRepoUrl =
    options.githubRepoUrl !== undefined
      ? options.githubRepoUrl
      : "https://github.com/maya/atlas-api";

  const user: UserProfile = {
    id: IDS.user,
    email: "maya@chronodoc.dev",
    name: "Maya Lin",
    token_balance: options.tokenBalance ?? 12450,
    linked_providers: options.linkedProviders ?? ["github"],
  };

  const projects: ProjectOut[] = [];
  if (projectCount >= 1) {
    projects.push({
      id: IDS.project1,
      name: "Atlas API",
      github_repo_url: githubRepoUrl,
      default_branch: "main",
      last_synced_commit_sha: "a1b2c3d4e5f6789012345678901234567890abcd",
      created_at: "2026-12-01T10:00:00Z",
      created_by: role === "owner" ? IDS.user : IDS.collab,
      collaborator_count: 2,
      role,
    });
  }
  if (projectCount >= 2) {
    projects.push({
      id: IDS.project2,
      name: "Beacon SDK",
      github_repo_url: "https://github.com/maya/beacon-sdk",
      default_branch: "main",
      last_synced_commit_sha: "b2c3d4e5f6789012345678901234567890abcde1",
      created_at: "2026-12-10T10:00:00Z",
      created_by: IDS.user,
      collaborator_count: 1,
      role,
    });
  }

  const collaboratorsByProject: Record<string, CollaboratorOut[]> = {};
  const docsByProject: Record<string, DocumentWithSectionsOut[]> = {};
  const pendingUpdatesByProject: Record<string, PendingUpdateOut[]> = {};
  const jobsByProject: Record<string, GenerationJobOut[]> = {};
  const revisionsBySection: Record<string, RevisionOut[]> = {};

  for (const proj of projects) {
    collaboratorsByProject[proj.id] =
      role === "owner"
        ? [
            {
              user_id: IDS.user,
              email: user.email,
              name: user.name,
              role: "owner",
              joined_at: "2026-12-01T10:00:00Z",
            },
            {
              user_id: IDS.collab,
              email: "devon@chronodoc.dev",
              name: "Devon Patel",
              role: "editor",
              joined_at: "2026-12-05T14:30:00Z",
            },
          ]
        : [
            {
              user_id: IDS.collab,
              email: "devon@chronodoc.dev",
              name: "Devon Patel",
              role: "owner",
              joined_at: "2026-12-01T10:00:00Z",
            },
            {
              user_id: IDS.user,
              email: user.email,
              name: user.name,
              role,
              joined_at: "2026-12-05T14:30:00Z",
            },
          ];

    const projDocs: DocumentWithSectionsOut[] =
      proj.id === IDS.project1
        ? options.docs !== undefined
          ? structuredClone(options.docs)
          : [
              defaultDoc(
                proj.id,
                options.sections ? structuredClone(options.sections) : undefined,
              ),
            ]
        : [
            {
              id: `doc-${proj.id}`,
              project_id: proj.id,
              title: "SDK Quickstart",
              slug: "sdk-quickstart",
              created_at: "2026-12-11T10:00:00Z",
              sections: [
                {
                  id: `sec-${proj.id}-1`,
                  document_id: `doc-${proj.id}`,
                  project_id: proj.id,
                  heading: "Installation",
                  heading_level: 2,
                  position: 0,
                  content: "Install with `npm install @beacon/sdk`.",
                  sync_mode: "auto",
                  version: 1,
                  updated_at: "2026-12-11T10:00:00Z",
                },
              ],
            },
          ];
    docsByProject[proj.id] = projDocs;

    const firstSection = projDocs[0]?.sections[0];
    if (firstSection) {
      revisionsBySection[firstSection.id] = [
        {
          id: IDS.rev1,
          section_id: firstSection.id,
          content: "Use an API key header on every request.",
          source: "import",
          author_id: IDS.user,
          commit_sha: null,
          created_at: "2026-12-02T12:00:00Z",
        },
        {
          id: IDS.rev2,
          section_id: firstSection.id,
          content: firstSection.content,
          source: "manual",
          author_id: IDS.user,
          commit_sha: null,
          created_at: "2026-12-20T09:15:00Z",
        },
      ];
    }

    pendingUpdatesByProject[proj.id] =
      proj.id === IDS.project1 && options.pendingUpdates !== undefined
        ? structuredClone(options.pendingUpdates)
        : firstSection
          ? [defaultPendingUpdate(firstSection)]
          : [];

    jobsByProject[proj.id] =
      proj.id === IDS.project1 && options.jobs !== undefined
        ? structuredClone(options.jobs)
        : [
            {
              id: IDS.job1,
              project_id: proj.id,
              triggered_by: IDS.user,
              job_type: "full_gen",
              status: "completed",
              progress_pct: 100,
              reserved_tokens: 4000,
              error_message: null,
              created_at: "2026-12-22T08:00:00Z",
              finished_at: "2026-12-22T08:01:12Z",
              settled_at: "2026-12-22T08:01:12Z",
            },
          ];
  }

  const state: MockInternalState = {
    authed,
    user,
    projects,
    collaboratorsByProject,
    docsByProject,
    revisionsBySection,
    pendingUpdatesByProject,
    jobsByProject,
    jobLastTransitionAt: {},
    seq: 1,
    webhookCounter: 0,
    repoDocFiles:
      options.repoDocFiles ??
      (options.hasExistingRepoDocs
        ? [
            { path: "README.md", content: "# Overview\n\nExisting README content." },
            { path: "docs/api.md", content: "# API\n\nExisting API documentation." },
          ]
        : []),
    nextSectionConflict: null,
    nextApproveConflict: null,
    nextLowTokens: null,
    nextDeleteLimit: null,
    nextCreateCapError: null,
    lastSearchUrl: null,
    reindexCalls: 0,
    approveForceCalls: 0,
  };

  const nextId = (prefix: string) => `${prefix}-${state.seq++}`;

  function findSection(
    projectId: string,
    sectionId: string,
  ): { doc: DocumentWithSectionsOut; section: SectionOut } | null {
    const docs = state.docsByProject[projectId] ?? [];
    for (const doc of docs) {
      const section = doc.sections.find((s) => s.id === sectionId);
      if (section) return { doc, section };
    }
    return null;
  }

  function advanceActiveJobs(projectId: string): void {
    const jobs = state.jobsByProject[projectId] ?? [];
    const now = Date.now();
    for (const job of jobs) {
      if (job.status !== "queued" && job.status !== "running") continue;
      const lastAt = state.jobLastTransitionAt[job.id] ?? 0;
      if (now - lastAt < 500) continue;

      if (job.status === "queued") {
        job.status = "running";
        job.progress_pct = 55;
        state.jobLastTransitionAt[job.id] = now;
      } else if (job.status === "running") {
        job.status = "completed";
        job.progress_pct = 100;
        job.finished_at = new Date().toISOString();
        job.settled_at = job.finished_at;
        state.jobLastTransitionAt[job.id] = now;
        // Refund unused portion of reserved tokens on settlement
        state.user.token_balance += 1500;
        // Populate generated docs if project had none
        const docs = state.docsByProject[projectId] ?? [];
        if (docs.length === 0) {
          const genDocId = nextId("gen-doc");
          const genSecId = nextId("gen-sec");
          docs.push({
            id: genDocId,
            project_id: projectId,
            title: "Architecture Overview",
            slug: "architecture-overview",
            created_at: new Date().toISOString(),
            sections: [
              {
                id: genSecId,
                document_id: genDocId,
                project_id: projectId,
                heading: "System Design",
                heading_level: 2,
                position: 0,
                content:
                  "Generated automatically from the repository.\n\nServices communicate over HTTPS with bearer auth.",
                sync_mode: "auto",
                version: 1,
                updated_at: new Date().toISOString(),
              },
            ],
          });
          state.docsByProject[projectId] = docs;
        }
      }
    }
  }

  await page.route(`${API_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const method = req.method().toUpperCase();

    if (method === "OPTIONS") {
      await fulfillEmpty(route, 204);
      return;
    }

    const url = new URL(req.url());
    const pathname = url.pathname;

    // Auth
    if (pathname === "/auth/me" && method === "GET") {
      if (!state.authed) {
        await fulfillJson(route, 401, { detail: "Not authenticated" });
        return;
      }
      await fulfillJson(route, 200, state.user);
      return;
    }

    if (pathname === "/auth/logout" && method === "POST") {
      state.authed = false;
      await fulfillEmpty(route, 204);
      return;
    }

    if (!state.authed) {
      await fulfillJson(route, 401, { detail: "Not authenticated" });
      return;
    }

    // Usage dashboard
    if (pathname === "/usage/summary" && method === "GET") {
      const days = Number(url.searchParams.get("days") ?? 14);
      const today = new Date();
      const daily = Array.from({ length: days }, (_, idx) => {
        const d = new Date(
          Date.UTC(
            today.getUTCFullYear(),
            today.getUTCMonth(),
            today.getUTCDate() - (days - 1 - idx),
          ),
        );
        return {
          date: d.toISOString().slice(0, 10),
          tokens_used: idx === days - 1 ? 4200 : idx === days - 3 ? 1800 : 0,
        };
      });
      await fulfillJson(route, 200, {
        token_balance: state.user.token_balance,
        reserved_tokens: 0,
        total_granted: Math.max(50000, state.user.token_balance + 6000),
        total_spent: 6000,
        full_gen_cap: 25000,
        section_regen_cap: 4000,
        window_days: days,
        by_action: [
          { action: "full_gen", label: "Full repo generation", tokens_used: 4200, run_count: 1 },
          { action: "section_regen", label: "Section refresh", tokens_used: 1800, run_count: 1 },
          { action: "webhook_sync", label: "Webhook sync", tokens_used: 0, run_count: 0 },
        ],
        by_project: [
          {
            project_id: IDS.project1,
            project_name: "Atlas API",
            is_deleted: false,
            tokens_used: 6000,
            run_count: 2,
          },
        ],
        daily_usage: daily,
        recommendations: [
          {
            id: "heavy_single_item",
            title: "API Reference was your largest cost",
            description:
              "API Reference (backend/app/main.py) used 2,400 tokens in one run. Refresh just that section when it changes instead of regenerating everything.",
            tone: "tip",
            action_label: null,
            action_path: null,
          },
        ],
      });
      return;
    }

    if (pathname === "/usage/activity" && method === "GET") {
      const actionFilter = url.searchParams.get("action");
      const allItems = [
        {
          id: "e2e-act-1",
          project_id: IDS.project1,
          project_name: "Atlas API",
          is_project_deleted: false,
          action: "full_gen",
          action_label: "Full repo generation",
          summary: "Generated 2 docs from 3 files",
          tokens_used: 4200,
          prompt_tokens: 2800,
          completion_tokens: 1400,
          model_name: "gemini-2.5-flash-lite",
          commit_sha: "a1b2c3d4e5f67890",
          items: [
            { label: "Repository plan", kind: "plan", tokens: 600, files: [] },
            {
              label: "API Reference",
              kind: "document",
              tokens: 2400,
              files: ["backend/app/main.py", "backend/app/projects/router.py"],
            },
            {
              label: "Auth Guide",
              kind: "document",
              tokens: 1200,
              files: ["backend/app/auth/router.py"],
            },
          ],
          created_at: new Date().toISOString(),
        },
        {
          id: "e2e-act-2",
          project_id: IDS.project1,
          project_name: "Atlas API",
          is_project_deleted: false,
          action: "section_regen",
          action_label: "Section refresh",
          summary: 'Refreshed section "Authentication" in API Reference',
          tokens_used: 1800,
          prompt_tokens: 1100,
          completion_tokens: 700,
          model_name: "gemini-2.5-flash-lite",
          commit_sha: "f1e2d3c4b5a67890",
          items: [
            {
              label: "API Reference / Authentication",
              kind: "section",
              tokens: 1800,
              files: ["backend/app/auth/router.py"],
            },
          ],
          created_at: new Date(Date.now() - 86400 * 1000).toISOString(),
        },
      ];
      const filtered = actionFilter
        ? allItems.filter((item) => item.action === actionFilter)
        : allItems;
      await fulfillJson(route, 200, {
        items: filtered,
        total: filtered.length,
        limit: 15,
        offset: 0,
        has_more: false,
      });
      return;
    }

    // Inspect repo for existing Markdown docs
    if (pathname === "/projects/inspect-repo" && method === "POST") {
      if (!state.user.linked_providers.includes("github")) {
        await fulfillJson(route, 400, {
          detail:
            "The project owner must link a GitHub account before attaching or generating from a repository",
        });
        return;
      }
      const body = (await req.postDataJSON()) as {
        github_repo_url: string;
        default_branch?: string | null;
      };
      const docFiles = state.repoDocFiles.map((f) => ({
        path: f.path,
        size: Buffer.byteLength(f.content, "utf-8"),
      }));
      await fulfillJson(route, 200, {
        repo_url: body.github_repo_url,
        default_branch: body.default_branch || "main",
        commit_sha: "abc123def4567890abc123def4567890abc123de",
        has_existing_docs: docFiles.length > 0,
        doc_files: docFiles,
        total_doc_files: docFiles.length,
      });
      return;
    }

    // Projects list & create
    if (pathname === "/projects" && method === "GET") {
      const list: ProjectListItem[] = state.projects.map(
        ({ created_by: _cb, collaborator_count: _cc, ...rest }) => rest,
      );
      await fulfillJson(route, 200, list);
      return;
    }

    if (pathname === "/projects" && method === "POST") {
      if (state.nextCreateCapError) {
        const msg = state.nextCreateCapError;
        state.nextCreateCapError = null;
        await fulfillJson(route, 409, { detail: msg });
        return;
      }
      if (state.projects.length >= 2) {
        await fulfillJson(route, 409, {
          detail: "Maximum of 2 active projects reached.",
        });
        return;
      }
      const body = req.postDataJSON() as {
        name: string;
        github_repo_url?: string | null;
        default_branch?: string;
      };
      const newProjId = nextId("proj");
      const created: ProjectOut = {
        id: newProjId,
        name: body.name,
        github_repo_url: body.github_repo_url ?? null,
        default_branch: body.default_branch ?? "main",
        last_synced_commit_sha: null,
        created_at: new Date().toISOString(),
        created_by: state.user.id,
        collaborator_count: 1,
        role: "owner",
      };
      state.projects.push(created);
      state.collaboratorsByProject[newProjId] = [
        {
          user_id: state.user.id,
          email: state.user.email,
          name: state.user.name,
          role: "owner",
          joined_at: created.created_at,
        },
      ];
      state.docsByProject[newProjId] = [];
      state.pendingUpdatesByProject[newProjId] = [];
      state.jobsByProject[newProjId] = [];
      await fulfillJson(route, 201, created);
      return;
    }

    // Project scoped routes
    const projectMatch = pathname.match(/^\/projects\/([^/]+)(\/.*)?$/);
    if (!projectMatch) {
      await fulfillJson(route, 404, { detail: `Unmocked route: ${method} ${pathname}` });
      return;
    }

    const projectId = projectMatch[1];
    const subPath = projectMatch[2] ?? "";
    const project = state.projects.find((p) => p.id === projectId);

    if (!project) {
      await fulfillJson(route, 404, { detail: "Project not found" });
      return;
    }

    // /projects/:projectId
    if (subPath === "") {
      if (method === "GET") {
        await fulfillJson(route, 200, project);
        return;
      }
      if (method === "PATCH") {
        const body = req.postDataJSON() as Partial<ProjectOut>;
        if (
          body.github_repo_url !== undefined &&
          body.github_repo_url !== project.github_repo_url &&
          (state.docsByProject[projectId]?.length ?? 0) > 0
        ) {
          await fulfillJson(route, 409, {
            detail:
              "Cannot attach or change the GitHub repository once a project already has documents.",
          });
          return;
        }
        if (body.name !== undefined) project.name = body.name;
        if (body.github_repo_url !== undefined)
          project.github_repo_url = body.github_repo_url;
        if (body.default_branch !== undefined)
          project.default_branch = body.default_branch;
        await fulfillJson(route, 200, project);
        return;
      }
      if (method === "DELETE") {
        if (state.nextDeleteLimit) {
          const msg = state.nextDeleteLimit;
          state.nextDeleteLimit = null;
          await fulfillJson(route, 429, { detail: msg });
          return;
        }
        state.projects = state.projects.filter((p) => p.id !== projectId);
        await fulfillEmpty(route, 204);
        return;
      }
    }

    // Collaborators
    if (subPath === "/collaborators" && method === "GET") {
      await fulfillJson(route, 200, state.collaboratorsByProject[projectId] ?? []);
      return;
    }

    const collabMatch = subPath.match(/^\/collaborators\/([^/]+)$/);
    if (collabMatch) {
      const targetUserId = collabMatch[1];
      const collabs = state.collaboratorsByProject[projectId] ?? [];
      const member = collabs.find((c) => c.user_id === targetUserId);
      if (!member) {
        await fulfillJson(route, 404, { detail: "Collaborator not found" });
        return;
      }
      if (method === "PATCH") {
        const body = req.postDataJSON() as { role: "editor" | "viewer" };
        member.role = body.role;
        await fulfillJson(route, 200, member);
        return;
      }
      if (method === "DELETE") {
        state.collaboratorsByProject[projectId] = collabs.filter(
          (c) => c.user_id !== targetUserId,
        );
        project.collaborator_count = state.collaboratorsByProject[projectId].length;
        await fulfillEmpty(route, 204);
        return;
      }
    }

    if (subPath === "/transfer-ownership" && method === "POST") {
      const body = req.postDataJSON() as { new_owner_id: string };
      const collabs = state.collaboratorsByProject[projectId] ?? [];
      const target = collabs.find((c) => c.user_id === body.new_owner_id);
      if (!target) {
        await fulfillJson(route, 404, { detail: "Collaborator not found" });
        return;
      }
      for (const c of collabs) {
        if (c.role === "owner") c.role = "editor";
      }
      target.role = "owner";
      if (target.user_id !== state.user.id) {
        project.role = "editor";
      } else {
        project.role = "owner";
      }
      await fulfillJson(route, 200, target);
      return;
    }

    // Webhook secret
    if (subPath === "/webhook-secret" && method === "POST") {
      state.webhookCounter += 1;
      await fulfillJson(route, 200, {
        webhook_secret: `whsec_ephemeral_secret_${state.webhookCounter}_9a8b7c6d`,
      });
      return;
    }

    // Documents list / create
    if (subPath === "/documents") {
      const docs = state.docsByProject[projectId] ?? [];
      if (method === "GET") {
        const items: DocumentListItem[] = docs.map((d) => ({
          id: d.id,
          title: d.title,
          slug: d.slug,
          created_at: d.created_at,
        }));
        await fulfillJson(route, 200, items);
        return;
      }
      if (method === "POST") {
        const body = req.postDataJSON() as { title: string; slug?: string };
        const docSlug = body.slug?.trim() || slugify(body.title);
        if (docs.some((d) => d.slug === docSlug)) {
          await fulfillJson(route, 409, {
            detail: "A document with this slug already exists.",
          });
          return;
        }
        const created: DocumentWithSectionsOut = {
          id: nextId("doc"),
          project_id: projectId,
          title: body.title,
          slug: docSlug,
          created_at: new Date().toISOString(),
          sections: [],
        };
        docs.push(created);
        state.docsByProject[projectId] = docs;
        const out: DocumentOut = {
          id: created.id,
          project_id: created.project_id,
          title: created.title,
          slug: created.slug,
          created_at: created.created_at,
        };
        await fulfillJson(route, 201, out);
        return;
      }
    }

    // Import existing repo Markdown docs from GitHub
    if (subPath === "/documents/import-from-github" && method === "POST") {
      const existing = state.docsByProject[projectId] ?? [];
      if (existing.length > 0) {
        await fulfillJson(route, 409, { detail: "Project already has documents." });
        return;
      }
      const imported: DocumentWithSectionsOut[] = state.repoDocFiles.map((f, idx) => {
        const docId = `gh-doc-${state.seq++}`;
        const secId = `gh-sec-${state.seq++}`;
        const stem = f.path.replace(/\.(md|markdown)$/i, "");
        const slug = slugify(stem.replace(/\//g, "-"));
        const title = stem
          .split("/")
          .map((p) => (p.toLowerCase() === "readme" ? "README" : p))
          .join(" / ");
        const sec: SectionOut = {
          id: secId,
          document_id: docId,
          project_id: projectId,
          heading: title,
          heading_level: 1,
          position: idx,
          content: f.content,
          sync_mode: "auto",
          version: 1,
          updated_at: new Date().toISOString(),
        };
        return {
          id: docId,
          project_id: projectId,
          title,
          slug,
          created_at: new Date().toISOString(),
          sections: [sec],
        };
      });
      state.docsByProject[projectId] = imported;
      project.last_synced_commit_sha = "abc123def4567890abc123def4567890abc123de";
      await fulfillJson(route, 201, imported);
      return;
    }

    // Import Markdown
    if (subPath === "/documents/import" && method === "POST") {
      const contentType = req.headers()["content-type"] ?? "";
      const parsed = parseMultipartFiles(contentType, req.postDataBuffer());
      const docs = state.docsByProject[projectId] ?? [];
      const imported: DocumentWithSectionsOut[] = [];

      for (const file of parsed) {
        const baseTitle = file.filename.replace(/\.(md|markdown)$/i, "");
        const title = baseTitle
          .replace(/[-_]+/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase());
        const docId = nextId("doc");
        const doc: DocumentWithSectionsOut = {
          id: docId,
          project_id: projectId,
          title,
          slug: slugify(baseTitle),
          created_at: new Date().toISOString(),
          sections: parseMarkdownIntoSections(
            file.content,
            projectId,
            docId,
            () => nextId("sec"),
          ),
        };
        docs.push(doc);
        imported.push(doc);
      }

      state.docsByProject[projectId] = docs;
      await fulfillJson(route, 201, imported);
      return;
    }

    // Document detail / update / delete / create section
    const docSectionsMatch = subPath.match(/^\/documents\/([^/]+)\/sections$/);
    if (docSectionsMatch && method === "POST") {
      const docId = docSectionsMatch[1];
      const doc = (state.docsByProject[projectId] ?? []).find(
        (d) => d.id === docId,
      );
      if (!doc) {
        await fulfillJson(route, 404, { detail: "Document not found" });
        return;
      }
      const body = req.postDataJSON() as {
        heading: string;
        heading_level?: number;
        position?: number;
        content?: string;
        sync_mode?: SyncMode;
      };
      const created: SectionOut = {
        id: nextId("sec"),
        document_id: doc.id,
        project_id: projectId,
        heading: body.heading,
        heading_level: body.heading_level ?? 2,
        position: body.position ?? doc.sections.length,
        content: body.content ?? "",
        sync_mode: body.sync_mode ?? "auto",
        version: 1,
        updated_at: new Date().toISOString(),
      };
      doc.sections.push(created);
      state.revisionsBySection[created.id] = [
        {
          id: nextId("rev"),
          section_id: created.id,
          content: created.content,
          source: "manual",
          author_id: state.user.id,
          commit_sha: null,
          created_at: created.updated_at,
        },
      ];
      await fulfillJson(route, 201, created);
      return;
    }

    const docMatch = subPath.match(/^\/documents\/([^/]+)$/);
    if (docMatch) {
      const docId = docMatch[1];
      const docs = state.docsByProject[projectId] ?? [];
      const doc = docs.find((d) => d.id === docId);
      if (!doc) {
        await fulfillJson(route, 404, { detail: "Document not found" });
        return;
      }
      if (method === "GET") {
        await fulfillJson(route, 200, doc);
        return;
      }
      if (method === "PATCH") {
        const body = req.postDataJSON() as { title?: string; slug?: string };
        if (body.title !== undefined) doc.title = body.title;
        if (body.slug !== undefined) doc.slug = body.slug;
        await fulfillJson(route, 200, {
          id: doc.id,
          project_id: doc.project_id,
          title: doc.title,
          slug: doc.slug,
          created_at: doc.created_at,
        });
        return;
      }
      if (method === "DELETE") {
        state.docsByProject[projectId] = docs.filter((d) => d.id !== docId);
        await fulfillEmpty(route, 204);
        return;
      }
    }

    // Section regenerate
    const regenMatch = subPath.match(/^\/sections\/([^/]+)\/regenerate$/);
    if (regenMatch && method === "POST") {
      if (state.nextLowTokens) {
        const msg = state.nextLowTokens;
        state.nextLowTokens = null;
        await fulfillJson(route, 402, { detail: msg });
        return;
      }
      const sectionId = regenMatch[1];
      const found = findSection(projectId, sectionId);
      if (!found) {
        await fulfillJson(route, 404, { detail: "Section not found" });
        return;
      }
      const createdUpdate: PendingUpdateOut = {
        id: nextId("upd"),
        section_id: found.section.id,
        document_id: found.doc.id,
        section_heading: found.section.heading,
        base_version: found.section.version,
        current_version: found.section.version,
        current_content: found.section.content,
        sync_mode: found.section.sync_mode,
        proposed_content: `${found.section.content}\n\nUpdated via AI section regeneration.`,
        commit_sha: "c0ffee1234567890abcdef1234567890abcdef12",
        status: "pending",
        reviewed_by: null,
        reviewed_at: null,
        created_at: new Date().toISOString(),
      };
      state.pendingUpdatesByProject[projectId] = [
        createdUpdate,
        ...(state.pendingUpdatesByProject[projectId] ?? []),
      ];
      state.user.token_balance = Math.max(0, state.user.token_balance - 250);
      await fulfillJson(route, 201, createdUpdate);
      return;
    }

    // Section revisions restore
    const restoreMatch = subPath.match(
      /^\/sections\/([^/]+)\/revisions\/([^/]+)\/restore$/,
    );
    if (restoreMatch && method === "POST") {
      const [, sectionId, revisionId] = restoreMatch;
      const found = findSection(projectId, sectionId);
      const rev = (state.revisionsBySection[sectionId] ?? []).find(
        (r) => r.id === revisionId,
      );
      if (!found || !rev) {
        await fulfillJson(route, 404, { detail: "Revision not found" });
        return;
      }
      found.section.content = rev.content;
      found.section.version += 1;
      found.section.updated_at = new Date().toISOString();
      state.revisionsBySection[sectionId] = [
        ...(state.revisionsBySection[sectionId] ?? []),
        {
          id: nextId("rev"),
          section_id: sectionId,
          content: rev.content,
          source: "manual",
          author_id: state.user.id,
          commit_sha: null,
          created_at: found.section.updated_at,
        },
      ];
      await fulfillJson(route, 200, found.section);
      return;
    }

    // Section revisions list
    const revsMatch = subPath.match(/^\/sections\/([^/]+)\/revisions$/);
    if (revsMatch && method === "GET") {
      const sectionId = revsMatch[1];
      await fulfillJson(route, 200, state.revisionsBySection[sectionId] ?? []);
      return;
    }

    // Section PATCH / DELETE
    const secMatch = subPath.match(/^\/sections\/([^/]+)$/);
    if (secMatch) {
      const sectionId = secMatch[1];
      const found = findSection(projectId, sectionId);
      if (!found) {
        await fulfillJson(route, 404, { detail: "Section not found" });
        return;
      }
      if (method === "PATCH") {
        const body = req.postDataJSON() as {
          heading?: string;
          heading_level?: number;
          position?: number;
          content?: string;
          sync_mode?: SyncMode;
          expected_version?: number;
        };

        if (state.nextSectionConflict) {
          const override = state.nextSectionConflict;
          state.nextSectionConflict = null;
          const nextVer = override.current_version ?? found.section.version + 1;
          const serverContent =
            override.current_content ??
            `${found.section.content}\n\n[Concurrent edit from teammate]`;
          found.section.version = nextVer;
          found.section.content = serverContent;
          await fulfillJson(route, 409, {
            detail: {
              message:
                override.message ??
                "Section was modified concurrently by another collaborator.",
              current_version: nextVer,
              current_content: serverContent,
            },
          });
          return;
        }

        if (
          body.content !== undefined &&
          body.expected_version !== undefined &&
          body.expected_version !== found.section.version
        ) {
          await fulfillJson(route, 409, {
            detail: {
              message: "Version mismatch while saving section.",
              current_version: found.section.version,
              current_content: found.section.content,
            },
          });
          return;
        }

        if (body.heading !== undefined) found.section.heading = body.heading;
        if (body.heading_level !== undefined)
          found.section.heading_level = body.heading_level;
        if (body.position !== undefined) found.section.position = body.position;
        if (body.sync_mode !== undefined)
          found.section.sync_mode = body.sync_mode;
        if (body.content !== undefined) {
          found.section.content = body.content;
          found.section.version += 1;
          found.section.updated_at = new Date().toISOString();
          state.revisionsBySection[sectionId] = [
            ...(state.revisionsBySection[sectionId] ?? []),
            {
              id: nextId("rev"),
              section_id: sectionId,
              content: body.content,
              source: "manual",
              author_id: state.user.id,
              commit_sha: null,
              created_at: found.section.updated_at,
            },
          ];
        }
        await fulfillJson(route, 200, found.section);
        return;
      }
      if (method === "DELETE") {
        found.doc.sections = found.doc.sections.filter(
          (s) => s.id !== sectionId,
        );
        await fulfillEmpty(route, 204);
        return;
      }
    }

    // Pending updates
    if (subPath === "/pending-updates" && method === "GET") {
      const statusFilter = url.searchParams.get("status");
      const all = state.pendingUpdatesByProject[projectId] ?? [];
      const filtered =
        statusFilter && statusFilter.trim() !== ""
          ? all.filter((u) => u.status === statusFilter)
          : all;
      await fulfillJson(route, 200, filtered);
      return;
    }

    const approveMatch = subPath.match(/^\/pending-updates\/([^/]+)\/approve$/);
    if (approveMatch && method === "POST") {
      const updateId = approveMatch[1];
      const force = url.searchParams.get("force") === "true";
      const updates = state.pendingUpdatesByProject[projectId] ?? [];
      const update = updates.find((u) => u.id === updateId);
      if (!update) {
        await fulfillJson(route, 404, { detail: "Pending update not found" });
        return;
      }
      if (force) {
        state.approveForceCalls += 1;
      }
      if (!force && state.nextApproveConflict) {
        const override = state.nextApproveConflict;
        state.nextApproveConflict = null;
        const currentVersion = override.current_version ?? update.current_version + 1;
        const currentContent =
          override.current_content ??
          `${update.current_content}\n\n[Edited manually since proposal was generated]`;
        update.current_version = currentVersion;
        update.current_content = currentContent;
        await fulfillJson(route, 409, {
          detail: {
            message:
              override.message ??
              "Section has changed since this update was proposed. Review the latest content or force approve.",
            current_version: currentVersion,
            current_content: currentContent,
          },
        });
        return;
      }
      update.status = "approved";
      update.reviewed_by = state.user.id;
      update.reviewed_at = new Date().toISOString();
      const found = findSection(projectId, update.section_id);
      if (found) {
        found.section.content = update.proposed_content;
        found.section.version += 1;
        found.section.updated_at = update.reviewed_at;
      }
      await fulfillJson(route, 200, update);
      return;
    }

    const rejectMatch = subPath.match(/^\/pending-updates\/([^/]+)\/reject$/);
    if (rejectMatch && method === "POST") {
      const updateId = rejectMatch[1];
      const updates = state.pendingUpdatesByProject[projectId] ?? [];
      const update = updates.find((u) => u.id === updateId);
      if (!update) {
        await fulfillJson(route, 404, { detail: "Pending update not found" });
        return;
      }
      update.status = "rejected";
      update.reviewed_by = state.user.id;
      update.reviewed_at = new Date().toISOString();
      await fulfillJson(route, 200, update);
      return;
    }

    // Search
    if (subPath === "/search" && method === "GET") {
      state.lastSearchUrl = req.url();
      const q = (url.searchParams.get("q") ?? "").toLowerCase().trim();
      const syncMode = url.searchParams.get("sync_mode");
      const docs = state.docsByProject[projectId] ?? [];
      const hits: SearchHitOut[] = [];
      for (const doc of docs) {
        for (const sec of doc.sections) {
          if (syncMode && sec.sync_mode !== syncMode) continue;
          const haystack = `${doc.title} ${sec.heading} ${sec.content}`.toLowerCase();
          if (!q || haystack.includes(q)) {
            hits.push({
              section_id: sec.id,
              document_id: doc.id,
              document_title: doc.title,
              document_slug: doc.slug,
              section_heading: sec.heading,
              heading_level: sec.heading_level,
              content: sec.content,
              sync_mode: sec.sync_mode,
              version: sec.version,
              score: 0.94,
            });
          }
        }
      }
      await fulfillJson(route, 200, hits);
      return;
    }

    // Reindex
    if (subPath === "/reindex" && method === "POST") {
      state.reindexCalls += 1;
      await fulfillJson(route, 202, {
        status: "accepted",
        project_id: projectId,
      });
      return;
    }

    // Generation & Jobs
    if (subPath === "/generate" && method === "POST") {
      if (state.nextLowTokens) {
        const msg = state.nextLowTokens;
        state.nextLowTokens = null;
        await fulfillJson(route, 402, { detail: msg });
        return;
      }
      const newJobId = nextId("job");
      const reserved = 4000;
      state.user.token_balance = Math.max(0, state.user.token_balance - reserved);
      const job: GenerationJobOut = {
        id: newJobId,
        project_id: projectId,
        triggered_by: state.user.id,
        job_type: "full_gen",
        status: "queued",
        progress_pct: 15,
        reserved_tokens: reserved,
        error_message: null,
        created_at: new Date().toISOString(),
        finished_at: null,
        settled_at: null,
      };
      state.jobsByProject[projectId] = [
        job,
        ...(state.jobsByProject[projectId] ?? []),
      ];
      state.jobLastTransitionAt[job.id] = Date.now();
      await fulfillJson(route, 202, {
        job_id: job.id,
        status: job.status,
        reserved_tokens: reserved,
      });
      return;
    }

    if (subPath === "/jobs" && method === "GET") {
      advanceActiveJobs(projectId);
      await fulfillJson(route, 200, state.jobsByProject[projectId] ?? []);
      return;
    }

    const jobMatch = subPath.match(/^\/jobs\/([^/]+)$/);
    if (jobMatch && method === "GET") {
      advanceActiveJobs(projectId);
      const job = (state.jobsByProject[projectId] ?? []).find(
        (j) => j.id === jobMatch[1],
      );
      if (!job) {
        await fulfillJson(route, 404, { detail: "Job not found" });
        return;
      }
      await fulfillJson(route, 200, job);
      return;
    }

    await fulfillJson(route, 404, { detail: `Unmocked route: ${method} ${pathname}` });
  });

  return {
    state,
    pageErrors,
    assertNoPageErrors,
    forceSectionConflict(detail = {}) {
      state.nextSectionConflict = detail;
    },
    forceApproveConflict(detail = {}) {
      state.nextApproveConflict = detail;
    },
    forceLowTokens(
      message = "Insufficient tokens: 4,000 required, 250 available.",
    ) {
      state.nextLowTokens = message;
    },
    forceDeleteLimit(
      message = "Monthly project deletion limit reached (maximum 2 deletions per month).",
    ) {
      state.nextDeleteLimit = message;
    },
    forceCreateProjectCap(
      message = "Maximum of 2 active projects reached. Delete a project first.",
    ) {
      state.nextCreateCapError = message;
    },
  };
}

export const test = base.extend<{ _autoPageErrorGuard: void }>({
  _autoPageErrorGuard: [
    async ({ page }, use) => {
      const errors: Error[] = [];
      page.on("pageerror", (err) => errors.push(err));
      await use();
      expect(
        errors.map((e) => e.stack ?? e.message),
        "Uncaught pageerror detected during test",
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
