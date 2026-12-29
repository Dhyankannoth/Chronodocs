import { useRef, useState, type DragEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { FileText, Upload, X } from "lucide-react";
import { ApiError, importDocuments } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { DocumentWithSectionsOut } from "../../api/types";
import { AlertBanner, Button, Modal } from "../../components/ui";

const ALLOWED_EXTENSIONS = [".md", ".markdown"];
export const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;

function hasAllowedExtension(filename: string): boolean {
  const lower = filename.toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function mapImportError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.status) {
      case 400:
        return err.message || "One or more Markdown files could not be parsed.";
      case 409:
        return err.message || "A document with the same slug already exists in this project.";
      case 413:
        return err.message || "One or more files exceed the 2 MB upload limit.";
      case 415:
        return err.message || "Only .md and .markdown files are supported.";
      default:
        return err.message || "Could not import Markdown files.";
    }
  }
  return "Could not import Markdown files.";
}

export interface ImportMarkdownModalProps {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onImported?: (docs: DocumentWithSectionsOut[]) => void;
}

export function ImportMarkdownModal({
  open,
  projectId,
  onClose,
  onImported,
}: ImportMarkdownModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [files, setFiles] = useState<File[]>([]);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const importMutation = useMutation({
    mutationFn: (selected: File[]) => importDocuments(projectId, selected),
    onSuccess: async (imported) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.documents(projectId) });
      for (const doc of imported) {
        queryClient.setQueryData(queryKeys.document(projectId, doc.id), doc);
      }
      setFiles([]);
      setValidationErrors([]);
      setServerError(null);
      onImported?.(imported);
      onClose();
      if (imported.length > 0) {
        navigate(`/projects/${projectId}/docs/${imported[0].id}`);
      }
    },
    onError: (err) => {
      setServerError(mapImportError(err));
    },
  });

  function resetAndClose() {
    if (importMutation.isPending) return;
    setFiles([]);
    setValidationErrors([]);
    setServerError(null);
    setIsDragging(false);
    onClose();
  }

  function addFiles(incoming: FileList | File[]) {
    const nextErrors: string[] = [];
    const nextValid: File[] = [];

    for (const file of Array.from(incoming)) {
      if (!hasAllowedExtension(file.name)) {
        nextErrors.push(`${file.name}: only .md and .markdown files are allowed.`);
        continue;
      }
      if (file.size > MAX_MARKDOWN_BYTES) {
        nextErrors.push(`${file.name}: exceeds the 2 MB maximum file size.`);
        continue;
      }
      nextValid.push(file);
    }

    setServerError(null);
    setValidationErrors(nextErrors);
    if (nextValid.length > 0) {
      setFiles((prev) => {
        const existing = new Set(prev.map((f) => `${f.name}:${f.size}:${f.lastModified}`));
        const merged = [...prev];
        for (const file of nextValid) {
          const key = `${file.name}:${file.size}:${file.lastModified}`;
          if (!existing.has(key)) {
            existing.add(key);
            merged.push(file);
          }
        }
        return merged;
      });
    }
  }

  function removeFile(index: number) {
    setFiles((prev) => prev.filter((_, idx) => idx !== index));
    setServerError(null);
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      addFiles(e.dataTransfer.files);
    }
  }

  function handleSubmit() {
    if (files.length === 0) return;
    setServerError(null);
    importMutation.mutate(files);
  }

  return (
    <Modal
      open={open}
      title="Import Markdown"
      description="Upload one or more .md or .markdown files (up to 2 MB each) to create documents and sections."
      onClose={resetAndClose}
    >
      <div className="space-y-4">
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center rounded-ui-md border border-dashed px-4 py-8 text-center transition-[background-color,border-color] duration-[140ms] ease-signature ${
            isDragging
              ? "border-accent-teal-solid bg-accent-teal-bg"
              : "border-hairline-strong bg-layer-1"
          }`}
        >
          <Upload className="h-5 w-5 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
          <p className="mt-2 text-[13px] font-medium text-ink-display">
            Drop Markdown files here
          </p>
          <p className="mt-0.5 text-xs text-ink-muted">
            Accepted formats: .md, .markdown (max 2 MB per file)
          </p>
          <input
            ref={inputRef}
            id="markdown-import-input"
            type="file"
            multiple
            accept=".md,.markdown"
            aria-label="Choose Markdown files"
            className="sr-only"
            onChange={(e) => {
              if (e.target.files?.length) {
                addFiles(e.target.files);
              }
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-3"
            onClick={() => inputRef.current?.click()}
          >
            Choose files
          </Button>
        </div>

        {validationErrors.length > 0 && (
          <AlertBanner tone="error" title="Some files were skipped">
            <ul className="list-disc space-y-0.5 pl-4">
              {validationErrors.map((msg) => (
                <li key={msg}>{msg}</li>
              ))}
            </ul>
          </AlertBanner>
        )}

        {serverError && (
          <AlertBanner tone="error" title="Import failed">
            {serverError}
          </AlertBanner>
        )}

        {files.length > 0 && (
          <ul className="divide-y divide-hairline-subtle rounded-ui-md border border-hairline bg-layer-1">
            {files.map((file, idx) => (
              <li
                key={`${file.name}-${file.size}-${file.lastModified}`}
                className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FileText
                    className="h-4 w-4 shrink-0 text-ink-muted"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span className="truncate font-mono text-xs text-ink-display">
                    {file.name}
                  </span>
                  <span className="shrink-0 text-xs text-ink-muted tabular-nums">
                    {formatFileSize(file.size)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => removeFile(idx)}
                  aria-label={`Remove ${file.name}`}
                  className="rounded-ui-sm p-1 text-ink-muted transition-colors hover:bg-layer-4 hover:text-ink-display focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
          <Button
            type="button"
            variant="secondary"
            onClick={resetAndClose}
            disabled={importMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={files.length === 0}
            loading={importMutation.isPending}
            onClick={handleSubmit}
          >
            {files.length > 1 ? `Import ${files.length} files` : "Import"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
