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

      <div className="max-h-44 overflow-y-auto rounded-xl border border-white/[0.09] bg-white/[0.03]">
        <ul className="divide-y divide-white/[0.06]">
          {inspection.doc_files.map((file) => (
            <li
              key={file.path}
              className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2 font-mono text-slate-200">
                <FileText
                  className="h-3.5 w-3.5 shrink-0 text-slate-500"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="truncate">{file.path}</span>
              </span>
              <span className="shrink-0 text-slate-500 tabular-nums">
                {formatFileSize(file.size)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <label
        className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-4 py-3.5 transition-[background-color,border-color] duration-[150ms] ease-signature ${
          generateDocs
            ? "border-white/[0.22] bg-white/[0.07]"
            : "border-white/[0.09] bg-white/[0.025] hover:border-white/[0.16]"
        }`}
      >
        <input
          type="checkbox"
          checked={generateDocs}
          onChange={(e) => onGenerateDocsChange(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-white/20 accent-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
        />
        <span className="text-[13px]">
          <span className="block font-medium text-white">
            Generate documentation with AI
          </span>
          <span className="mt-0.5 block text-xs text-slate-400">
            {generateDocs
              ? "Starts a background AI generation job to document the codebase."
              : "Imports the existing Markdown files above into Chronodoc with 0 tokens used."}
          </span>
        </span>
      </label>

      <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] pt-5">
        <Button
          variant="secondary"
          onClick={onBack}
          disabled={isSubmitting}
          className="h-10 rounded-xl border-white/[0.10] bg-white/[0.04] px-4 text-sm text-slate-300 hover:border-white/[0.18] hover:bg-white/[0.08] hover:text-white"
        >
          Back
        </Button>
        <Button
          variant="primary"
          loading={isSubmitting}
          onClick={onConfirm}
          className="h-10 rounded-xl bg-white px-5 text-sm text-slate-950 hover:bg-slate-100"
        >
          {primaryLabel}
        </Button>
      </div>
    </div>
  );
}
