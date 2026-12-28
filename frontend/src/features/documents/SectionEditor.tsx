import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, createSection, updateSection } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type {
  ConflictDetail,
  SectionCreate,
  SectionOut,
  SectionUpdate,
  SyncMode,
} from "../../api/types";
import { AlertBanner, Badge, Button, Modal } from "../../components/ui";
import { SafeMarkdown } from "./SafeMarkdown";

interface SyncModeFieldProps {
  name: string;
  value: SyncMode;
  onChange: (mode: SyncMode) => void;
}

function SyncModeField({ name, value, onChange }: SyncModeFieldProps) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-medium text-zinc-700">Sync mode</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${
            value === "auto"
              ? "border-teal-700 bg-teal-50/40"
              : "border-stone-200 bg-white hover:bg-stone-50"
          }`}
        >
          <input
            type="radio"
            name={name}
            value="auto"
            checked={value === "auto"}
            onChange={() => onChange("auto")}
            className="mt-0.5 accent-teal-700"
          />
          <span className="min-w-0">
            <span className="block text-xs font-medium text-zinc-900">
              Auto-synced
            </span>
            <span className="mt-0.5 block text-xs leading-relaxed text-zinc-500">
              Eligible for regeneration and update proposals when code changes.
            </span>
          </span>
        </label>
        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${
            value === "manual"
              ? "border-teal-700 bg-teal-50/40"
              : "border-stone-200 bg-white hover:bg-stone-50"
          }`}
        >
          <input
            type="radio"
            name={name}
            value="manual"
            checked={value === "manual"}
            onChange={() => onChange("manual")}
            className="mt-0.5 accent-teal-700"
          />
          <span className="min-w-0">
            <span className="block text-xs font-medium text-zinc-900">Manual</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-zinc-500">
              Maintained by hand; left untouched by automated sync runs.
            </span>
          </span>
        </label>
      </div>
    </fieldset>
  );
}

interface MarkdownEditorFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
}

function MarkdownEditorField({
  id,
  value,
  onChange,
  rows = 8,
}: MarkdownEditorFieldProps) {
  const [tab, setTab] = useState<"write" | "preview">("write");

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-zinc-700">
          Content
        </label>
        <div
          className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5"
          role="tablist"
          aria-label="Content view mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "write"}
            onClick={() => setTab("write")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              tab === "write"
                ? "bg-white text-zinc-900 border border-stone-200"
                : "text-zinc-600 hover:text-zinc-900 border border-transparent"
            }`}
          >
            Write
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "preview"}
            onClick={() => setTab("preview")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              tab === "preview"
                ? "bg-white text-zinc-900 border border-stone-200"
                : "text-zinc-600 hover:text-zinc-900 border border-transparent"
            }`}
          >
            Preview
          </button>
        </div>
      </div>

      {tab === "write" ? (
        <textarea
          id={id}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Write Markdown content..."
          className="w-full rounded-lg border border-stone-200 bg-white px-3 py-2.5 font-mono text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
      ) : (
        <div className="min-h-[160px] rounded-lg border border-stone-200 bg-stone-50/40 px-4 py-3">
          {value.trim() ? (
            <SafeMarkdown content={value} />
          ) : (
            <p className="text-sm text-zinc-500">Nothing to preview yet.</p>
          )}
        </div>
      )}
    </div>
  );
}

export interface SectionEditorProps {
  projectId: string;
  docId: string;
  section: SectionOut;
  onCancel: () => void;
  onSaved: (updated: SectionOut) => void;
}

export function SectionEditor({
  projectId,
  docId,
  section,
  onCancel,
  onSaved,
}: SectionEditorProps) {
  const queryClient = useQueryClient();

  const [heading, setHeading] = useState(section.heading);
  const [headingLevel, setHeadingLevel] = useState(section.heading_level);
  const [syncMode, setSyncMode] = useState<SyncMode>(section.sync_mode);
  const [content, setContent] = useState(section.content);
  const [baseContent, setBaseContent] = useState(section.content);
  const [baseVersion, setBaseVersion] = useState(section.version);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictDetail | null>(null);

  const saveMutation = useMutation({
    mutationFn: (payload: SectionUpdate) =>
      updateSection(projectId, section.id, payload),
    onSuccess: async (updated) => {
      setConflict(null);
      setError(null);
      setBaseContent(updated.content);
      setBaseVersion(updated.version);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.document(projectId, docId),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.revisions(projectId, section.id),
      });
      onSaved(updated);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409 && err.conflict) {
        setConflict(err.conflict);
        setError(null);
        return;
      }
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Could not save section.");
      }
    },
  });

  function buildPayload(expectedVersion?: number): SectionUpdate | null {
    const trimmedHeading = heading.trim();
    if (!trimmedHeading) {
      setError("Section heading is required.");
      return null;
    }

    const payload: SectionUpdate = {};
    if (trimmedHeading !== section.heading) payload.heading = trimmedHeading;
    if (headingLevel !== section.heading_level) {
      payload.heading_level = headingLevel;
    }
    if (syncMode !== section.sync_mode) payload.sync_mode = syncMode;

    const contentChanged = content !== baseContent;
    if (contentChanged || expectedVersion !== undefined) {
      payload.content = content;
      payload.expected_version = expectedVersion ?? baseVersion;
    }

    return payload;
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const payload = buildPayload();
    if (!payload) return;

    if (Object.keys(payload).length === 0) {
      onCancel();
      return;
    }

    saveMutation.mutate(payload);
  }

  async function handleUseServerVersion() {
    if (!conflict) return;
    setContent(conflict.current_content);
    setBaseContent(conflict.current_content);
    setBaseVersion(conflict.current_version);
    setConflict(null);
    setError(null);
    await queryClient.invalidateQueries({
      queryKey: queryKeys.document(projectId, docId),
    });
  }

  function handleOverwriteWithDraft() {
    if (!conflict) return;
    const payload = buildPayload(conflict.current_version);
    if (!payload) return;
    saveMutation.mutate(payload);
  }

  return (
    <>
      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-xl border border-stone-300 bg-stone-50/40 p-4 sm:p-5"
        aria-label={`Edit section ${section.heading}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-zinc-900">Edit section</h3>
            <Badge tone="neutral" className="tabular-nums">
              v{baseVersion}
            </Badge>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
          <div>
            <label
              htmlFor={`section-heading-${section.id}`}
              className="mb-1 block text-xs font-medium text-zinc-700"
            >
              Heading
            </label>
            <input
              id={`section-heading-${section.id}`}
              type="text"
              value={heading}
              onChange={(e) => setHeading(e.target.value)}
              className="h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm text-zinc-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
            />
          </div>
          <div>
            <label
              htmlFor={`section-level-${section.id}`}
              className="mb-1 block text-xs font-medium text-zinc-700"
            >
              Heading level
            </label>
            <select
              id={`section-level-${section.id}`}
              value={headingLevel}
              onChange={(e) => setHeadingLevel(Number(e.target.value))}
              className="h-9 w-full rounded-lg border border-stone-200 bg-white px-2.5 text-sm text-zinc-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
            >
              {[1, 2, 3, 4, 5, 6].map((lvl) => (
                <option key={lvl} value={lvl}>
                  H{lvl}
                </option>
              ))}
            </select>
          </div>
        </div>

        <SyncModeField
          name={`sync-mode-${section.id}`}
          value={syncMode}
          onChange={setSyncMode}
        />

        <MarkdownEditorField
          id={`section-content-${section.id}`}
          value={content}
          onChange={setContent}
          rows={10}
        />

        {error && <AlertBanner tone="error">{error}</AlertBanner>}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onCancel}
            disabled={saveMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={saveMutation.isPending}
          >
            Save section
          </Button>
        </div>
      </form>

      <Modal
        open={Boolean(conflict)}
        title="Version conflict"
        description={
          conflict?.message ??
          "This section was updated by someone else while you were editing. Your draft has been preserved."
        }
        onClose={() => setConflict(null)}
        maxWidth="max-w-3xl"
      >
        {conflict && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex min-w-0 flex-col rounded-lg border border-stone-200 bg-stone-50/60">
                <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-2">
                  <span className="text-xs font-medium text-zinc-900">
                    Latest server version
                  </span>
                  <Badge tone="teal" className="tabular-nums">
                    v{conflict.current_version}
                  </Badge>
                </div>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-zinc-800">
                  {conflict.current_content || "(empty)"}
                </pre>
              </div>

              <div className="flex min-w-0 flex-col rounded-lg border border-stone-200 bg-white">
                <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-2">
                  <span className="text-xs font-medium text-zinc-900">
                    Your draft
                  </span>
                  <Badge tone="neutral" className="tabular-nums">
                    Based on v{baseVersion}
                  </Badge>
                </div>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-zinc-800">
                  {content || "(empty)"}
                </pre>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                onClick={handleUseServerVersion}
                disabled={saveMutation.isPending}
              >
                Use latest server version
              </Button>
              <Button
                type="button"
                variant="primary"
                loading={saveMutation.isPending}
                onClick={handleOverwriteWithDraft}
              >
                Overwrite with my draft
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}

export interface CreateSectionModalProps {
  open: boolean;
  projectId: string;
  docId: string;
  nextPosition: number;
  onClose: () => void;
  onCreated?: (section: SectionOut) => void;
}

export function CreateSectionModal({
  open,
  projectId,
  docId,
  nextPosition,
  onClose,
  onCreated,
}: CreateSectionModalProps) {
  const queryClient = useQueryClient();
  const [heading, setHeading] = useState("");
  const [headingLevel, setHeadingLevel] = useState(2);
  const [syncMode, setSyncMode] = useState<SyncMode>("auto");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: (payload: SectionCreate) =>
      createSection(projectId, docId, payload),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.document(projectId, docId),
      });
      setHeading("");
      setHeadingLevel(2);
      setSyncMode("auto");
      setContent("");
      setError(null);
      onCreated?.(created);
      onClose();
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : "Could not add section.");
    },
  });

  function handleClose() {
    if (createMutation.isPending) return;
    setError(null);
    onClose();
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = heading.trim();
    if (!trimmed) {
      setError("Section heading is required.");
      return;
    }
    setError(null);
    createMutation.mutate({
      heading: trimmed,
      heading_level: headingLevel,
      position: nextPosition,
      content,
      sync_mode: syncMode,
    });
  }

  return (
    <Modal
      open={open}
      title="Add section"
      description="Create a new Markdown section in this document."
      onClose={handleClose}
      maxWidth="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
          <div>
            <label
              htmlFor="new-section-heading"
              className="mb-1 block text-xs font-medium text-zinc-700"
            >
              Heading
            </label>
            <input
              id="new-section-heading"
              type="text"
              required
              value={heading}
              onChange={(e) => setHeading(e.target.value)}
              placeholder="Getting started"
              className="h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
            />
          </div>
          <div>
            <label
              htmlFor="new-section-level"
              className="mb-1 block text-xs font-medium text-zinc-700"
            >
              Heading level
            </label>
            <select
              id="new-section-level"
              value={headingLevel}
              onChange={(e) => setHeadingLevel(Number(e.target.value))}
              className="h-9 w-full rounded-lg border border-stone-200 bg-white px-2.5 text-sm text-zinc-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
            >
              {[1, 2, 3, 4, 5, 6].map((lvl) => (
                <option key={lvl} value={lvl}>
                  H{lvl}
                </option>
              ))}
            </select>
          </div>
        </div>

        <SyncModeField
          name="new-section-sync-mode"
          value={syncMode}
          onChange={setSyncMode}
        />

        <MarkdownEditorField
          id="new-section-content"
          value={content}
          onChange={setContent}
          rows={8}
        />

        {error && <AlertBanner tone="error">{error}</AlertBanner>}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            onClick={handleClose}
            disabled={createMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={createMutation.isPending}
          >
            Add section
          </Button>
        </div>
      </form>
    </Modal>
  );
}
