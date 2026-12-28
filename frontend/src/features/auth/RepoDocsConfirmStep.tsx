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

      <p className="text-sm text-zinc-700">
        Found{" "}
        <span className="font-medium text-zinc-900 tabular-nums">
          {count} {count === 1 ? "Markdown file" : "Markdown files"}
        </span>{" "}
        in{" "}
        <span className="font-mono text-xs text-zinc-900">
          {inspection.repo_url.replace(/^https:\/\/github\.com\//, "")}
        </span>{" "}
        on <span className="font-mono text-xs text-zinc-700">{inspection.default_branch}</span>.
      </p>

      <div className="max-h-44 overflow-y-auto rounded-lg border border-stone-200 bg-stone-50">
        <ul className="divide-y divide-stone-200/70">
          {inspection.doc_files.map((file) => (
            <li
              key={file.path}
              className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2 font-mono text-zinc-800">
                <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" strokeWidth={1.5} aria-hidden="true" />
                <span className="truncate">{file.path}</span>
              </span>
              <span className="shrink-0 text-zinc-500 tabular-nums">
                {formatFileSize(file.size)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-stone-200 bg-white px-3.5 py-3 transition-colors hover:bg-stone-50">
        <input
          type="checkbox"
          checked={generateDocs}
          onChange={(e) => onGenerateDocsChange(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-stone-300 text-teal-700 focus:ring-teal-700"
        />
        <span className="text-sm">
          <span className="block font-medium text-zinc-900">
            Generate documentation with AI
          </span>
          <span className="mt-0.5 block text-xs text-zinc-500">
            {generateDocs
              ? "Starts a background AI generation job to document the codebase."
              : "Imports the existing Markdown files above into Chronodoc with 0 tokens used."}
          </span>
        </span>
      </label>

      <div className="flex items-center justify-end gap-2 border-t border-stone-100 pt-4">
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
