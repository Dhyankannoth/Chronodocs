export const PENDING_GITHUB_INTENT_KEY = "chronodoc.pending_github_intent";
export const PENDING_GITHUB_INTENT_TTL_MS = 15 * 60 * 1000;

const GITHUB_REPO_URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/;

export function isValidGitHubRepoUrl(url: string): boolean {
  const cleaned = url.trim();
  const match = GITHUB_REPO_URL_RE.exec(cleaned);
  if (!match) return false;
  const owner = match[1];
  const rawRepo = match[2];
  const repo = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;
  if (!owner || !repo || owner === "." || owner === ".." || repo === "." || repo === "..") {
    return false;
  }
  return true;
}

export function normalizeGitHubRepoUrl(url: string): string {
  const cleaned = url.trim();
  const match = GITHUB_REPO_URL_RE.exec(cleaned);
  if (!match) return cleaned;
  const owner = match[1];
  const rawRepo = match[2];
  const repo = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;
  return `https://github.com/${owner}/${repo}`;
}

export type PendingGitHubIntent =
  | {
      kind: "create_with_repo";
      userId: string;
      createdAt: number;
      name: string;
      github_repo_url: string;
      default_branch: string;
      slotIndex?: 0 | 1;
    }
  | {
      kind: "attach_repo";
      userId: string;
      createdAt: number;
      projectId: string;
      name: string;
      github_repo_url: string;
      default_branch: string;
    }
  | {
      kind: "generate_only";
      userId: string;
      createdAt: number;
      projectId: string;
    };

export function savePendingGitHubIntent(intent: PendingGitHubIntent): void {
  try {
    window.sessionStorage.setItem(
      PENDING_GITHUB_INTENT_KEY,
      JSON.stringify(intent),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function clearPendingGitHubIntent(): void {
  try {
    window.sessionStorage.removeItem(PENDING_GITHUB_INTENT_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function consumePendingGitHubIntent(
  currentUserId: string,
  expectedKind?: PendingGitHubIntent["kind"],
): PendingGitHubIntent | null {
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(PENDING_GITHUB_INTENT_KEY);
    if (!raw) return null;
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearPendingGitHubIntent();
    return null;
  }

  if (!parsed || typeof parsed !== "object") {
    clearPendingGitHubIntent();
    return null;
  }

  const intent = parsed as Partial<PendingGitHubIntent>;
  if (
    intent.userId !== currentUserId ||
    typeof intent.createdAt !== "number" ||
    Date.now() - intent.createdAt > PENDING_GITHUB_INTENT_TTL_MS ||
    (intent.kind !== "create_with_repo" &&
      intent.kind !== "attach_repo" &&
      intent.kind !== "generate_only")
  ) {
    clearPendingGitHubIntent();
    return null;
  }

  if (expectedKind && intent.kind !== expectedKind) {
    return null;
  }

  clearPendingGitHubIntent();
  return intent as PendingGitHubIntent;
}
