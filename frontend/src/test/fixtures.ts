import type {
  CollaboratorOut,
  DocumentListItem,
  DocumentWithSectionsOut,
  GenerationJobOut,
  PendingUpdateOut,
  ProjectListItem,
  ProjectOut,
  RevisionOut,
  SearchHitOut,
  SectionOut,
  UserProfile,
} from "../api/types";

export const TEST_USER: UserProfile = {
  id: "11111111-1111-1111-1111-111111111111",
  email: "maya@chronodoc.dev",
  name: "Maya Lin",
  token_balance: 12450,
  linked_providers: ["github"],
};

export const TEST_PROJECT_ID = "22222222-2222-2222-2222-222222222222";
export const TEST_DOC_ID = "33333333-3333-3333-3333-333333333333";
export const TEST_SECTION_ID = "44444444-4444-4444-4444-444444444444";
export const TEST_SECTION_2_ID = "55555555-5555-5555-5555-555555555555";
export const TEST_UPDATE_ID = "66666666-6666-6666-6666-666666666666";
export const TEST_JOB_ID = "77777777-7777-7777-7777-777777777777";
export const TEST_REVISION_ID = "88888888-8888-8888-8888-888888888888";
export const TEST_COLLAB_USER_ID = "99999999-9999-9999-9999-999999999999";

export const TEST_PROJECT_LIST_ITEM: ProjectListItem = {
  id: TEST_PROJECT_ID,
  name: "Atlas API",
  github_repo_url: "https://github.com/maya/atlas-api",
  default_branch: "main",
  last_synced_commit_sha: "a1b2c3d4e5f6789012345678901234567890abcd",
  created_at: "2026-12-01T10:00:00Z",
  role: "owner",
};

export const TEST_PROJECT: ProjectOut = {
  ...TEST_PROJECT_LIST_ITEM,
  created_by: TEST_USER.id,
  collaborator_count: 2,
};

export const TEST_COLLABORATORS: CollaboratorOut[] = [
  {
    user_id: TEST_USER.id,
    email: TEST_USER.email,
    name: TEST_USER.name,
    role: "owner",
    joined_at: "2026-12-01T10:00:00Z",
  },
  {
    user_id: TEST_COLLAB_USER_ID,
    email: "devon@chronodoc.dev",
    name: "Devon Patel",
    role: "editor",
    joined_at: "2026-12-05T14:30:00Z",
  },
];

export const TEST_SECTION_1: SectionOut = {
  id: TEST_SECTION_ID,
  document_id: TEST_DOC_ID,
  project_id: TEST_PROJECT_ID,
  heading: "Authentication",
  heading_level: 2,
  position: 0,
  content: "Use `Authorization: Bearer <token>` on every API call.\n\nTokens expire after 24 hours.",
  sync_mode: "auto",
  version: 2,
  updated_at: "2026-12-20T09:15:00Z",
};

export const TEST_SECTION_2: SectionOut = {
  id: TEST_SECTION_2_ID,
  document_id: TEST_DOC_ID,
  project_id: TEST_PROJECT_ID,
  heading: "Rate limits",
  heading_level: 2,
  position: 1,
  content: "Standard accounts may issue **120 requests per minute**.",
  sync_mode: "manual",
  version: 1,
  updated_at: "2026-12-21T11:00:00Z",
};

export const TEST_DOC_LIST_ITEM: DocumentListItem = {
  id: TEST_DOC_ID,
  title: "API Reference",
  slug: "api-reference",
  created_at: "2026-12-02T12:00:00Z",
};

export const TEST_DOC_WITH_SECTIONS: DocumentWithSectionsOut = {
  id: TEST_DOC_ID,
  project_id: TEST_PROJECT_ID,
  title: "API Reference",
  slug: "api-reference",
  created_at: "2026-12-02T12:00:00Z",
  sections: [TEST_SECTION_1, TEST_SECTION_2],
};

export const TEST_REVISIONS: RevisionOut[] = [
  {
    id: TEST_REVISION_ID,
    section_id: TEST_SECTION_ID,
    content: "Use an API key header on every request.",
    source: "import",
    author_id: TEST_USER.id,
    commit_sha: null,
    created_at: "2026-12-02T12:00:00Z",
  },
  {
    id: "88888888-8888-8888-8888-888888888889",
    section_id: TEST_SECTION_ID,
    content: TEST_SECTION_1.content,
    source: "manual",
    author_id: TEST_USER.id,
    commit_sha: null,
    created_at: "2026-12-20T09:15:00Z",
  },
];

export const TEST_PENDING_UPDATE: PendingUpdateOut = {
  id: TEST_UPDATE_ID,
  section_id: TEST_SECTION_ID,
  document_id: TEST_DOC_ID,
  section_heading: "Authentication",
  base_version: 2,
  current_version: 2,
  current_content: TEST_SECTION_1.content,
  sync_mode: "auto",
  proposed_content:
    "Use `Authorization: Bearer <token>` on every API call.\n\nTokens expire after 12 hours and support refresh rotation.",
  commit_sha: "f1e2d3c4b5a6789012345678901234567890beef",
  status: "pending",
  reviewed_by: null,
  reviewed_at: null,
  created_at: "2026-12-24T16:45:00Z",
};

export const TEST_JOB: GenerationJobOut = {
  id: TEST_JOB_ID,
  project_id: TEST_PROJECT_ID,
  triggered_by: TEST_USER.id,
  job_type: "full_gen",
  status: "completed",
  progress_pct: 100,
  reserved_tokens: 4000,
  error_message: null,
  created_at: "2026-12-22T08:00:00Z",
  finished_at: "2026-12-22T08:01:12Z",
  settled_at: "2026-12-22T08:01:12Z",
};

export const TEST_SEARCH_HITS: SearchHitOut[] = [
  {
    section_id: TEST_SECTION_ID,
    document_id: TEST_DOC_ID,
    document_title: "API Reference",
    document_slug: "api-reference",
    section_heading: "Authentication",
    heading_level: 2,
    content: TEST_SECTION_1.content,
    sync_mode: "auto",
    version: 2,
    score: 0.91,
  },
];
