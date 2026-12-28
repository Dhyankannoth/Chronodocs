import { beforeEach, describe, expect, it } from "vitest";
import {
  PENDING_GITHUB_INTENT_KEY,
  PENDING_GITHUB_INTENT_TTL_MS,
  clearPendingGitHubIntent,
  consumePendingGitHubIntent,
  isValidGitHubRepoUrl,
  normalizeGitHubRepoUrl,
  savePendingGitHubIntent,
} from "../githubLinkIntent";

describe("githubLinkIntent", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it("validates and normalizes GitHub repository URLs matching backend rules", () => {
    expect(isValidGitHubRepoUrl("https://github.com/maya/atlas-api")).toBe(true);
    expect(isValidGitHubRepoUrl("https://github.com/maya/atlas-api.git")).toBe(true);
    expect(normalizeGitHubRepoUrl("https://github.com/maya/atlas-api.git")).toBe(
      "https://github.com/maya/atlas-api",
    );
    expect(isValidGitHubRepoUrl("https://github.com/maya/atlas-api/")).toBe(true);

    expect(isValidGitHubRepoUrl("http://github.com/maya/atlas-api")).toBe(false);
    expect(isValidGitHubRepoUrl("https://gitlab.com/maya/atlas-api")).toBe(false);
    expect(isValidGitHubRepoUrl("https://github.com/maya")).toBe(false);
    expect(isValidGitHubRepoUrl("https://github.com/../atlas")).toBe(false);
    expect(isValidGitHubRepoUrl("not a url")).toBe(false);
  });

  it("consumes a matching intent exactly once (StrictMode safe)", () => {
    savePendingGitHubIntent({
      kind: "create_with_repo",
      userId: "user-1",
      createdAt: Date.now(),
      name: "Atlas",
      github_repo_url: "https://github.com/maya/atlas",
      default_branch: "main",
    });

    const first = consumePendingGitHubIntent("user-1", "create_with_repo");
    expect(first).not.toBeNull();
    expect(first?.kind).toBe("create_with_repo");

    const second = consumePendingGitHubIntent("user-1", "create_with_repo");
    expect(second).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_GITHUB_INTENT_KEY)).toBeNull();
  });

  it("rejects and clears intents belonging to a different user or expired TTL", () => {
    savePendingGitHubIntent({
      kind: "create_with_repo",
      userId: "user-1",
      createdAt: Date.now(),
      name: "Atlas",
      github_repo_url: "https://github.com/maya/atlas",
      default_branch: "main",
    });
    expect(consumePendingGitHubIntent("user-2", "create_with_repo")).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_GITHUB_INTENT_KEY)).toBeNull();

    savePendingGitHubIntent({
      kind: "generate_only",
      userId: "user-1",
      createdAt: Date.now() - PENDING_GITHUB_INTENT_TTL_MS - 1000,
      projectId: "proj-1",
    });
    expect(consumePendingGitHubIntent("user-1", "generate_only")).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_GITHUB_INTENT_KEY)).toBeNull();

    savePendingGitHubIntent({
      kind: "generate_only",
      userId: "user-1",
      createdAt: Date.now(),
      projectId: "proj-1",
    });
    clearPendingGitHubIntent();
    expect(window.sessionStorage.getItem(PENDING_GITHUB_INTENT_KEY)).toBeNull();
  });
});
