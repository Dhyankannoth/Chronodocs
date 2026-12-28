import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { API_URL } from "../api/client";
import {
  TEST_COLLABORATORS,
  TEST_DOC_LIST_ITEM,
  TEST_DOC_WITH_SECTIONS,
  TEST_JOB,
  TEST_PENDING_UPDATE,
  TEST_PROJECT,
  TEST_PROJECT_LIST_ITEM,
  TEST_REVISIONS,
  TEST_SEARCH_HITS,
  TEST_SECTION_1,
  TEST_USER,
} from "./fixtures";

export const defaultHandlers = [
  http.get(`${API_URL}/auth/me`, () => HttpResponse.json(TEST_USER)),
  http.post(`${API_URL}/auth/logout`, () => new HttpResponse(null, { status: 204 })),

  http.get(`${API_URL}/projects`, () => HttpResponse.json([TEST_PROJECT_LIST_ITEM])),
  http.post(`${API_URL}/projects/inspect-repo`, async ({ request }) => {
    const body = (await request.json()) as {
      github_repo_url: string;
      default_branch?: string | null;
    };
    return HttpResponse.json({
      repo_url: body.github_repo_url,
      default_branch: body.default_branch || "main",
      commit_sha: "abc123def4567890abc123def4567890abc123de",
      has_existing_docs: false,
      doc_files: [],
      total_doc_files: 0,
    });
  }),
  http.post(`${API_URL}/projects/:projectId/documents/import-from-github`, () =>
    HttpResponse.json([TEST_DOC_WITH_SECTIONS], { status: 201 }),
  ),
  http.post(`${API_URL}/projects`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        ...TEST_PROJECT,
        id: "new-project-id",
        name: String(body.name ?? "Untitled"),
        github_repo_url: (body.github_repo_url as string | null) ?? null,
        default_branch: String(body.default_branch ?? "main"),
        collaborator_count: 1,
      },
      { status: 201 },
    );
  }),
  http.get(`${API_URL}/projects/:projectId`, () => HttpResponse.json(TEST_PROJECT)),
  http.patch(`${API_URL}/projects/:projectId`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({ ...TEST_PROJECT, ...body });
  }),
  http.delete(`${API_URL}/projects/:projectId`, () => new HttpResponse(null, { status: 204 })),

  http.get(`${API_URL}/projects/:projectId/collaborators`, () =>
    HttpResponse.json(TEST_COLLABORATORS),
  ),
  http.patch(`${API_URL}/projects/:projectId/collaborators/:userId`, async ({ params, request }) => {
    const body = (await request.json()) as { role: "editor" | "viewer" };
    const found = TEST_COLLABORATORS.find((c) => c.user_id === params.userId) ?? TEST_COLLABORATORS[1];
    return HttpResponse.json({ ...found, role: body.role });
  }),
  http.delete(`${API_URL}/projects/:projectId/collaborators/:userId`, () =>
    new HttpResponse(null, { status: 204 }),
  ),
  http.post(`${API_URL}/projects/:projectId/transfer-ownership`, async ({ request }) => {
    const body = (await request.json()) as { new_owner_id: string };
    const found = TEST_COLLABORATORS.find((c) => c.user_id === body.new_owner_id) ?? TEST_COLLABORATORS[1];
    return HttpResponse.json({ ...found, role: "owner" });
  }),

  http.get(`${API_URL}/projects/:projectId/documents`, () =>
    HttpResponse.json([TEST_DOC_LIST_ITEM]),
  ),
  http.post(`${API_URL}/projects/:projectId/documents`, async ({ request }) => {
    const body = (await request.json()) as { title: string; slug?: string };
    return HttpResponse.json(
      {
        id: "new-doc-id",
        project_id: TEST_PROJECT.id,
        title: body.title,
        slug: body.slug ?? body.title.toLowerCase().replace(/\s+/g, "-"),
        created_at: "2026-12-25T00:00:00Z",
      },
      { status: 201 },
    );
  }),
  http.post(`${API_URL}/projects/:projectId/documents/import`, () =>
    HttpResponse.json([TEST_DOC_WITH_SECTIONS], { status: 201 }),
  ),
  http.get(`${API_URL}/projects/:projectId/documents/:docId`, () =>
    HttpResponse.json(TEST_DOC_WITH_SECTIONS),
  ),
  http.patch(`${API_URL}/projects/:projectId/documents/:docId`, async ({ request }) => {
    const body = (await request.json()) as { title?: string; slug?: string };
    return HttpResponse.json({
      id: TEST_DOC_WITH_SECTIONS.id,
      project_id: TEST_DOC_WITH_SECTIONS.project_id,
      title: body.title ?? TEST_DOC_WITH_SECTIONS.title,
      slug: body.slug ?? TEST_DOC_WITH_SECTIONS.slug,
      created_at: TEST_DOC_WITH_SECTIONS.created_at,
    });
  }),
  http.delete(`${API_URL}/projects/:projectId/documents/:docId`, () =>
    new HttpResponse(null, { status: 204 }),
  ),
  http.post(`${API_URL}/projects/:projectId/documents/:docId/sections`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        ...TEST_SECTION_1,
        id: "new-section-id",
        heading: String(body.heading ?? "New section"),
        heading_level: Number(body.heading_level ?? 2),
        content: String(body.content ?? ""),
        sync_mode: (body.sync_mode as "auto" | "manual") ?? "auto",
        position: Number(body.position ?? 2),
        version: 1,
      },
      { status: 201 },
    );
  }),
  http.patch(`${API_URL}/projects/:projectId/sections/:sectionId`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({
      ...TEST_SECTION_1,
      ...body,
      version: TEST_SECTION_1.version + (body.content !== undefined ? 1 : 0),
    });
  }),
  http.delete(`${API_URL}/projects/:projectId/sections/:sectionId`, () =>
    new HttpResponse(null, { status: 204 }),
  ),
  http.get(`${API_URL}/projects/:projectId/sections/:sectionId/revisions`, () =>
    HttpResponse.json(TEST_REVISIONS),
  ),
  http.post(
    `${API_URL}/projects/:projectId/sections/:sectionId/revisions/:revisionId/restore`,
    () =>
      HttpResponse.json({
        ...TEST_SECTION_1,
        content: TEST_REVISIONS[0].content,
        version: TEST_SECTION_1.version + 1,
      }),
  ),

  http.get(`${API_URL}/projects/:projectId/pending-updates`, ({ request }) => {
    const status = new URL(request.url).searchParams.get("status");
    if (status && status !== TEST_PENDING_UPDATE.status) {
      return HttpResponse.json([]);
    }
    return HttpResponse.json([TEST_PENDING_UPDATE]);
  }),
  http.post(`${API_URL}/projects/:projectId/pending-updates/:updateId/approve`, () =>
    HttpResponse.json({
      ...TEST_PENDING_UPDATE,
      status: "approved",
      reviewed_by: TEST_USER.id,
      reviewed_at: "2026-12-25T05:00:00Z",
    }),
  ),
  http.post(`${API_URL}/projects/:projectId/pending-updates/:updateId/reject`, () =>
    HttpResponse.json({
      ...TEST_PENDING_UPDATE,
      status: "rejected",
      reviewed_by: TEST_USER.id,
      reviewed_at: "2026-12-25T05:00:00Z",
    }),
  ),

  http.get(`${API_URL}/projects/:projectId/search`, () =>
    HttpResponse.json(TEST_SEARCH_HITS),
  ),
  http.post(`${API_URL}/projects/:projectId/reindex`, ({ params }) =>
    HttpResponse.json(
      { status: "accepted", project_id: params.projectId },
      { status: 202 },
    ),
  ),

  http.post(`${API_URL}/projects/:projectId/generate`, () =>
    HttpResponse.json(
      { job_id: TEST_JOB.id, status: "queued", reserved_tokens: 4000 },
      { status: 202 },
    ),
  ),
  http.get(`${API_URL}/projects/:projectId/jobs`, () =>
    HttpResponse.json([TEST_JOB]),
  ),
  http.get(`${API_URL}/projects/:projectId/jobs/:jobId`, () =>
    HttpResponse.json(TEST_JOB),
  ),
  http.post(`${API_URL}/projects/:projectId/sections/:sectionId/regenerate`, () =>
    HttpResponse.json(TEST_PENDING_UPDATE, { status: 201 }),
  ),

  http.post(`${API_URL}/projects/:projectId/webhook-secret`, () =>
    HttpResponse.json({ webhook_secret: "whsec_ephemeral_test_secret_123456" }),
  ),

  http.get(`${API_URL}/usage/summary`, ({ request }) => {
    const days = Number(new URL(request.url).searchParams.get("days") ?? 14);
    const today = new Date();
    const daily = Array.from({ length: days }, (_, idx) => {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1 - idx)));
      return {
        date: d.toISOString().slice(0, 10),
        tokens_used: idx === days - 1 ? 4200 : idx === days - 3 ? 1800 : 0,
      };
    });
    return HttpResponse.json({
      token_balance: 44000,
      reserved_tokens: 0,
      total_granted: 50000,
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
          project_id: TEST_PROJECT.id,
          project_name: TEST_PROJECT.name,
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
  }),
  http.get(`${API_URL}/usage/activity`, ({ request }) => {
    const action = new URL(request.url).searchParams.get("action");
    const items = [
      {
        id: "act-1",
        project_id: TEST_PROJECT.id,
        project_name: TEST_PROJECT.name,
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
        created_at: "2026-12-25T09:00:00Z",
      },
      {
        id: "act-2",
        project_id: TEST_PROJECT.id,
        project_name: TEST_PROJECT.name,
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
        created_at: "2026-12-24T12:00:00Z",
      },
    ];
    const filtered = action ? items.filter((item) => item.action === action) : items;
    return HttpResponse.json({
      items: filtered,
      total: filtered.length,
      limit: 15,
      offset: 0,
      has_more: false,
    });
  }),
];

export const server = setupServer(...defaultHandlers);
