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
import {
  AlertBanner,
  Badge,
  Button,
  DS_CARD,
  DS_INPUT,
  DS_SELECT,
  DS_TEXTAREA,
  Modal,
} from "../../components/ui";
import { SafeMarkdown } from "./SafeMarkdown";

interface SyncModeFieldProps {
  name: string;
  value: SyncMode;
  onChange: (mode: SyncMode) => void;
}

function SyncModeField({ name, value, onChange }: SyncModeFieldProps) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-medium text-ink-secondary">Sync mode</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-ui-md border px-3 py-2.5 text-left transition-[background-color,border-color] duration-[140ms] ease-signature ${
            value === "auto"
              ? "border-accent-teal-solid bg-accent-teal-bg"
              : "border-hairline bg-layer-3 hover:border-hairline-strong"
          }`}
        >
          <input
            type="radio"
            name={name}
            value="auto"
            checked={value === "auto"}
            onChange={() => onChange("auto")}
            className="mt-0.5 accent-accent-teal-solid"
          />
          <span className="min-w-0">
            <span className="block text-xs font-medium text-ink-display">
              Auto-synced
            </span>
            <span className="mt-0.5 block text-xs leading-relaxed text-ink-secondary">
              Eligible for regeneration and update proposals when code changes.
            </span>
          </span>
        </label>
        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-ui-md border px-3 py-2.5 text-left transition-[background-color,border-color] duration-[140ms] ease-signature ${
            value === "manual"
              ? "border-accent-teal-solid bg-accent-teal-bg"
              : "border-hairline bg-layer-3 hover:border-hairline-strong"
          }`}
        >
          <input
            type="radio"
            name={name}
            value="manual"
            checked={value === "manual"}
            onChange={() => onChange("manual")}
            className="mt-0.5 accent-accent-teal-solid"
          />
          <span className="min-w-0">
            <span className="block text-xs font-medium text-ink-display">
              Manual
            </span>
            <span className="mt-0.5 block text-xs leading-relaxed text-ink-secondary">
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
        <label htmlFor={id} className="text-xs font-medium text-ink-secondary">
          Content
        </label>
        <div
          className="inline-flex rounded-ui-sm border border-hairline bg-layer-1 p-0.5"
          role="tablist"
          aria-label="Content view mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "write"}
            onClick={() => setTab("write")}
            className={`rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan ${
              tab === "write"
                ? "border border-hairline bg-layer-4 text-ink-display"
                : "border border-transparent text-ink-muted hover:text-ink-body"
            }`}
          >
            Write
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "preview"}
            onClick={() => setTab("preview")}
            className={`rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan ${
              tab === "preview"
                ? "border border-hairline bg-layer-4 text-ink-display"
                : "border border-transparent text-ink-muted hover:text-ink-body"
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
          className={`${DS_TEXTAREA} font-mono text-[13px]`}
        />
      ) : (
        <div className="min-h-[160px] rounded-ui-sm border border-hairline bg-layer-2 px-4 py-3">
          {value.trim() ? (
            <SafeMarkdown content={value} />
          ) : (
            <p className="text-[13px] text-ink-muted">Nothing to preview yet.</p>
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
        className={`space-y-4 ${DS_CARD} border-hairline-strong p-4 sm:p-5`}
        aria-label={`Edit section ${section.heading}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-medium text-ink-display">
              Edit section
            </h3>
            <Badge tone="neutral" className="font-mono tabular-nums">
              v{baseVersion}
            </Badge>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
          <div>
            <label
              htmlFor={`section-heading-${section.id}`}
              className="mb-1 block text-xs font-medium text-ink-secondary"
            >
              Heading
            </label>
            <input
              id={`section-heading-${section.id}`}
              type="text"
              value={heading}
              onChange={(e) => setHeading(e.target.value)}
              className={DS_INPUT}
            />
          </div>
          <div>
            <label
              htmlFor={`section-level-${section.id}`}
              className="mb-1 block text-xs font-medium text-ink-secondary"
            >
              Heading level
            </label>
            <select
              id={`section-level-${section.id}`}
              value={headingLevel}
              onChange={(e) => setHeadingLevel(Number(e.target.value))}
              className={`w-full ${DS_SELECT} text-sm`}
            >
              {[1, 2, 3, 4, 5, 6].map((lvl) => (
                <option key={lvl} value={lvl} className="bg-layer-3 text-ink-body">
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

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline-subtle pt-3">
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
              <div className="flex min-w-0 flex-col overflow-hidden rounded-ui-md border border-status-warning-border bg-layer-1">
                <div className="flex items-center justify-between gap-2 border-b border-hairline-subtle bg-status-warning-bg px-3 py-2">
                  <span className="text-xs font-medium text-status-warning-fg">
                    Latest server version
                  </span>
                  <Badge tone="amber" className="font-mono tabular-nums">
                    v{conflict.current_version}
                  </Badge>
                </div>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-ink-body">
                  {conflict.current_content || "(empty)"}
                </pre>
              </div>

              <div className="flex min-w-0 flex-col overflow-hidden rounded-ui-md border border-hairline bg-layer-1">
                <div className="flex items-center justify-between gap-2 border-b border-hairline-subtle bg-layer-4 px-3 py-2">
                  <span className="text-xs font-medium text-ink-display">
                    Your draft
                  </span>
                  <Badge tone="neutral" className="font-mono tabular-nums">
                    Based on v{baseVersion}
                  </Badge>
                </div>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-ink-body">
                  {content || "(empty)"}
                </pre>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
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
              className="mb-1 block text-xs font-medium text-ink-secondary"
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
              className={DS_INPUT}
            />
          </div>
          <div>
            <label
              htmlFor="new-section-level"
              className="mb-1 block text-xs font-medium text-ink-secondary"
            >
              Heading level
            </label>
            <select
              id="new-section-level"
              value={headingLevel}
              onChange={(e) => setHeadingLevel(Number(e.target.value))}
              className={`w-full ${DS_SELECT} text-sm`}
            >
              {[1, 2, 3, 4, 5, 6].map((lvl) => (
                <option key={lvl} value={lvl} className="bg-layer-3 text-ink-body">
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

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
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
