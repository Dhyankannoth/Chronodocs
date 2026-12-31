import { IDS, expect, setupMockApi, test } from "./mockApi";

test.describe("Documents, Markdown Import, XSS Safety, OCC Conflicts, and Revisions", () => {
  test("imports multiple .md files and renders parsed sections", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1 });

    await page.goto(`/projects/${IDS.project1}/docs`);
    await page.getByRole("button", { name: "Import Markdown" }).click();

    const fileInput = page.locator("#markdown-import-input");
    await fileInput.setInputFiles([
      {
        name: "getting-started.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(
          "## Quick Install\n\nRun `npm install chronodoc` to get started.\n\n## Configuration\n\nSet `CHRONODOC_TOKEN` in your environment.\n",
        ),
      },
      {
        name: "webhooks-guide.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(
          "## Webhook Signatures\n\nVerify `X-Hub-Signature-256` on every incoming payload.\n",
        ),
      },
    ]);

    await expect(page.getByText("getting-started.md")).toBeVisible();
    await expect(page.getByText("webhooks-guide.md")).toBeVisible();

    await page.getByRole("button", { name: "Import 2 files" }).click();

    await expect(
      page.getByRole("heading", { name: "Getting Started", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Quick Install" }),
    ).toBeVisible();
    await expect(page.getByText("npm install chronodoc")).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Webhooks Guide/i }),
    ).toBeVisible();
  });

  test("sanitizes XSS payloads in live rendered Markdown", async ({ page }) => {
    const xssPayload =
      '<script>window.__xss=1</script><img src=x onerror="window.__xss=1">[bad](javascript:alert(1))\n\nSafe **bold** paragraph.';

    await setupMockApi(page, {
      projectCount: 1,
      sections: [
        {
          id: IDS.section1,
          document_id: IDS.doc1,
          project_id: IDS.project1,
          heading: "Security Check",
          heading_level: 2,
          position: 0,
          content: xssPayload,
          sync_mode: "auto",
          version: 1,
          updated_at: "2026-12-20T09:15:00Z",
        },
      ],
    });

    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await expect(
      page.getByRole("heading", { name: "Security Check" }),
    ).toBeVisible();
    await expect(page.locator(".md-prose strong")).toHaveText("bold");

    const xssAudit = await page.evaluate(() => {
      const proseNodes = Array.from(document.querySelectorAll(".md-prose"));
      let scriptCount = 0;
      let onerrorCount = 0;
      let jsHrefCount = 0;

      for (const root of proseNodes) {
        scriptCount += root.querySelectorAll("script").length;
        onerrorCount += root.querySelectorAll("[onerror]").length;
        for (const link of Array.from(root.querySelectorAll("a"))) {
          const href = (link.getAttribute("href") ?? "").trim().toLowerCase();
          if (href.startsWith("javascript:")) {
            jsHrefCount += 1;
          }
        }
      }

      return {
        xssGlobal: (window as unknown as { __xss?: unknown }).__xss,
        scriptCount,
        onerrorCount,
        jsHrefCount,
      };
    });

    expect(xssAudit.xssGlobal).toBeUndefined();
    expect(xssAudit.scriptCount).toBe(0);
    expect(xssAudit.onerrorCount).toBe(0);
    expect(xssAudit.jsHrefCount).toBe(0);
  });

  test("creates a blank document, edits section content, and toggles sync mode", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1 });

    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await expect(
      page.getByRole("heading", { name: "Authentication" }),
    ).toBeVisible();

    // Toggle sync mode on Authentication (auto -> manual)
    const syncToggle = page.getByRole("button", {
      name: "Toggle sync mode for Authentication",
    });
    await expect(syncToggle).toContainText("Auto-synced");
    await syncToggle.click();
    await expect(syncToggle).toContainText("Manual");

    // Edit section content
    await page.getByRole("button", { name: "Edit Authentication" }).click();
    await page
      .getByRole("textbox", { name: "Content" })
      .fill("Use short-lived OAuth2 bearer tokens with PKCE.");
    await page.getByRole("button", { name: "Save section" }).click();

    await expect(
      page.getByText("Use short-lived OAuth2 bearer tokens with PKCE."),
    ).toBeVisible();
    await expect(
      page.getByTestId("doc-actions-bar").getByText("v3", { exact: true }),
    ).toBeVisible();

    // Create a blank document and add a section
    await page.getByRole("button", { name: "New document" }).click();
    await page.getByLabel("Title").fill("Deployment Guide");
    await page.getByRole("button", { name: "Create document" }).click();

    await expect(
      page.getByRole("heading", { name: "Deployment Guide", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("This document has no sections"),
    ).toBeVisible();

    await page
      .getByTestId("doc-actions-bar")
      .getByRole("button", { name: "Add section" })
      .click();
    await page.getByLabel("Heading", { exact: true }).fill("Environment");
    await page
      .getByRole("textbox", { name: "Content" })
      .fill("Set `DATABASE_URL` before boot.");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Add section" })
      .click();

    await expect(
      page.getByRole("heading", { name: "Environment" }),
    ).toBeVisible();
    await expect(page.getByText("DATABASE_URL")).toBeVisible();
  });

  test("handles 409 OCC section conflict by preserving user draft and retrying with current_version", async ({
    page,
  }) => {
    const mock = await setupMockApi(page, { projectCount: 1 });

    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await page.getByRole("button", { name: "Edit Authentication" }).click();

    const userDraft =
      "My preserved local draft explaining OAuth token scopes.";
    await page.getByRole("textbox", { name: "Content" }).fill(userDraft);

    mock.forceSectionConflict({
      message: "Section was updated by another editor while you were typing.",
      current_version: 5,
      current_content: "Teammate concurrent update saved at v5.",
    });

    await page.getByRole("button", { name: "Save section" }).click();

    const conflictDialog = page.getByRole("dialog", {
      name: "Version conflict",
    });
    await expect(conflictDialog).toBeVisible();
    await expect(conflictDialog.getByText("v5", { exact: true })).toBeVisible();
    await expect(
      conflictDialog.getByText("Teammate concurrent update saved at v5."),
    ).toBeVisible();
    await expect(conflictDialog.getByText(userDraft)).toBeVisible();

    // Retry with server's current_version (5) -> saves as v6 with preserved draft
    await conflictDialog
      .getByRole("button", { name: "Overwrite with my draft" })
      .click();

    await expect(conflictDialog).toHaveCount(0);
    await expect(page.getByText(userDraft)).toBeVisible();
    await expect(
      page.getByTestId("doc-actions-bar").getByText("v6", { exact: true }),
    ).toBeVisible();
  });

  test("opens revision history drawer, toggles diff, and restores an older revision", async ({
    page,
  }) => {
    await setupMockApi(page, { projectCount: 1 });

    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await page
      .getByRole("button", { name: "History for Authentication" })
      .click();

    const drawer = page.getByRole("dialog", {
      name: "Revision history for Authentication",
    });
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByText("Use an API key header on every request."),
    ).toBeVisible();

    // Toggle diff on the older imported revision (second card, sorted newest first)
    const diffButtons = drawer.getByRole("button", { name: "Diff" });
    await diffButtons.last().click();
    await expect(drawer.getByRole("button", { name: "Hide diff" })).toBeVisible();

    // Restore the older imported revision
    const restoreButtons = drawer.getByRole("button", { name: "Restore" });
    await restoreButtons.last().click();

    await expect(
      drawer.getByText("Restored section to version v3."),
    ).toBeVisible();

    await drawer
      .getByRole("button", { name: "Close revision history" })
      .click();
    await expect(
      page.locator(`#section-${IDS.section1}`).getByText(
        "Use an API key header on every request.",
      ),
    ).toBeVisible();
  });

  test("renders Mermaid diagrams, toggles source view, and handles invalid syntax safely", async ({
    page,
  }) => {
    const markdownWithMermaid = [
      "Architecture overview:",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[Push] --> B[Webhook]",
      '  click A "javascript:alert(1)"',
      "```",
      "",
      "Broken example:",
      "",
      "```mermaid",
      "flowchart LR",
      "  A --> ??? [broken",
      "```",
    ].join("\n");

    const mock = await setupMockApi(page, {
      projectCount: 1,
      sections: [
        {
          id: IDS.section1,
          document_id: IDS.doc1,
          project_id: IDS.project1,
          heading: "System Flow",
          heading_level: 2,
          position: 0,
          content: markdownWithMermaid,
          sync_mode: "auto",
          version: 1,
          updated_at: "2026-12-20T09:15:00Z",
        },
      ],
    });

    await page.goto(`/projects/${IDS.project1}/docs/${IDS.doc1}`);
    await expect(
      page.getByRole("heading", { name: "System Flow" }),
    ).toBeVisible();

    const figures = page.locator("[data-mermaid-diagram='true']");
    await expect(figures).toHaveCount(2);

    const validFigure = figures.nth(0);
    const validSvg = validFigure.locator(".mermaid-diagram svg");
    await expect(validSvg).toBeVisible({ timeout: 15_000 });
    const box = await validSvg.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);

    // Toggle Source -> Diagram
    await validFigure.getByRole("button", { name: "Source" }).click();
    await expect(validFigure.locator("pre.mermaid-source")).toContainText(
      "flowchart LR",
    );
    await validFigure.getByRole("button", { name: "Diagram" }).click();
    await expect(validSvg).toBeVisible();

    // Invalid diagram fallback
    const invalidFigure = figures.nth(1);
    await expect(invalidFigure.getByText("Diagram syntax error")).toBeVisible({
      timeout: 15_000,
    });
    await expect(invalidFigure.locator("pre.mermaid-source")).toContainText(
      "A --> ??? [broken",
    );

    const audit = await page.evaluate(() => {
      const proseNodes = Array.from(document.querySelectorAll(".md-prose"));
      let scriptCount = 0;
      let jsHrefCount = 0;

      for (const root of proseNodes) {
        scriptCount += root.querySelectorAll("script").length;
        for (const link of Array.from(root.querySelectorAll("a"))) {
          const href = (link.getAttribute("href") ?? "").trim().toLowerCase();
          if (href.startsWith("javascript:")) {
            jsHrefCount += 1;
          }
        }
      }

      return {
        xssGlobal: (window as unknown as { __xss?: unknown }).__xss,
        scriptCount,
        jsHrefCount,
      };
    });

    expect(audit.xssGlobal).toBeUndefined();
    expect(audit.scriptCount).toBe(0);
    expect(audit.jsHrefCount).toBe(0);
    mock.assertNoPageErrors();
  });
});
