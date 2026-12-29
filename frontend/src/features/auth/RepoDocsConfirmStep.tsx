import { FileText } from "lucide-react";
import type { RepoInspectOut } from "../../api/types";
import { AlertBanner, Button } from "../../components/ui";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export interface RepoDocsConfirmStepProps {
  inspection: RepoInspectOut;
  actionPrefix: "Create" | "Attach";
  generateDocs: boolean;
  onGenerateDocsChange: (checked: boolean) => void;
  isSubmitting: boolean;
  error?: string | null;
  onBack: () => void;
  onConfirm: () => void;
}

export function RepoDocsConfirmStep({
  inspection,
  actionPrefix,
  generateDocs,
  onGenerateDocsChange,
  isSubmitting,
  error,
  onBack,
  onConfirm,
}: RepoDocsConfirmStepProps) {
  const count = inspection.total_doc_files;
  const primaryLabel = generateDocs
    ? `${actionPrefix} and generate docs`
    : `${actionPrefix} and import repo docs`;

  return (
    <div className="space-y-4">
      {error && <AlertBanner tone="error">{error}</AlertBanner>}

      <p className="text-[13px] text-ink-body">
        Found{" "}
        <span className="font-medium text-ink-display tabular-nums">
          {count} {count === 1 ? "Markdown file" : "Markdown files"}
        </span>{" "}
        in{" "}
        <span className="font-mono text-xs text-ink-display">
          {inspection.repo_url.replace(/^https:\/\/github\.com\//, "")}
        </span>{" "}
        on{" "}
        <span className="font-mono text-xs text-ink-secondary">
          {inspection.default_branch}
        </span>
        .
      </p>

      <div className="max-h-44 overflow-y-auto rounded-ui-md border border-hairline bg-layer-1">
        <ul className="divide-y divide-hairline-subtle">
          {inspection.doc_files.map((file) => (
            <li
              key={file.path}
              className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2 font-mono text-ink-body">
                <FileText
                  className="h-3.5 w-3.5 shrink-0 text-ink-muted"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="truncate">{file.path}</span>
              </span>
              <span className="shrink-0 text-ink-muted tabular-nums">
                {formatFileSize(file.size)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <label
        className={`flex cursor-pointer items-start gap-2.5 rounded-ui-md border px-3.5 py-3 transition-[background-color,border-color] duration-[140ms] ease-signature ${
          generateDocs
            ? "border-accent-teal-solid bg-accent-teal-bg"
            : "border-hairline bg-layer-1 hover:border-hairline-strong"
        }`}
      >
        <input
          type="checkbox"
          checked={generateDocs}
          onChange={(e) => onGenerateDocsChange(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded-ui-sm border-hairline accent-accent-teal-solid focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
        />
        <span className="text-[13px]">
          <span className="block font-medium text-ink-display">
            Generate documentation with AI
          </span>
          <span className="mt-0.5 block text-xs text-ink-secondary">
            {generateDocs
              ? "Starts a background AI generation job to document the codebase."
              : "Imports the existing Markdown files above into Chronodoc with 0 tokens used."}
          </span>
        </span>
      </label>

      <div className="flex items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
        <Button variant="secondary" onClick={onBack} disabled={isSubmitting}>
          Back
        </Button>
        <Button variant="primary" loading={isSubmitting} onClick={onConfirm}>
          {primaryLabel}
        </Button>
      </div>
    </div>
  );
}
