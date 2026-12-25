import {
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from "react-router-dom";
import {
  ArrowDown,
  ArrowUp,
  FileText,
  History,
  PanelLeft,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  ApiError,
  createDocument,
  deleteDocument,
  deleteSection,
  getDocument,
  listDocuments,
  updateDocument,
  updateSection,
} from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type {
  DocumentListItem,
  DocumentOut,
  ProjectOut,
  SectionOut,
} from "../../api/types";
import {
  AlertBanner,
  Badge,
  Button,
  EmptyState,
  Modal,
  Spinner,
  SyncModeDot,
} from "../../components/ui";
import { canEdit } from "../../lib/rbac";
import { ImportMarkdownModal } from "./ImportMarkdownModal";
import { RevisionHistoryDrawer } from "./RevisionHistoryDrawer";
import { SafeMarkdown } from "./SafeMarkdown";
import { CreateSectionModal, SectionEditor } from "./SectionEditor";

export interface DocumentsWorkspaceProps {
  generateBanner?: (project: ProjectOut) => ReactNode;
  regenerateButton?: (project: ProjectOut, section: SectionOut) => ReactNode;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function SectionHeading({
  level,
  children,
}: {
  level: number;
  children: ReactNode;
}) {
  const safeLevel = Math.min(6, Math.max(1, Math.round(level)));
  const sizeClass =
    safeLevel === 1
      ? "text-xl font-semibold tracking-tight text-zinc-900"
      : safeLevel === 2
        ? "text-lg font-semibold tracking-tight text-zinc-900"
        : safeLevel === 3
          ? "text-base font-semibold text-zinc-900"
          : "text-sm font-semibold text-zinc-900";

  switch (safeLevel) {
    case 1:
      return <h1 className={sizeClass}>{children}</h1>;
    case 2:
      return <h2 className={sizeClass}>{children}</h2>;
    case 3:
      return <h3 className={sizeClass}>{children}</h3>;
    case 4:
      return <h4 className={sizeClass}>{children}</h4>;
    case 5:
      return <h5 className={sizeClass}>{children}</h5>;
    default:
      return <h6 className={sizeClass}>{children}</h6>;
  }
}

interface DocumentFormModalProps {
  open: boolean;
  mode: "create" | "edit";
  projectId: string;
  initial?: { id: string; title: string; slug: string };
  onClose: () => void;
  onSuccess: (doc: DocumentOut) => void;
}

function DocumentFormModal({
  open,
  mode,
  projectId,
  initial,
  onClose,
  onSuccess,
}: DocumentFormModalProps) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(mode === "edit");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(initial?.title ?? "");
    setSlug(initial?.slug ?? "");
    setSlugTouched(mode === "edit");
    setError(null);
  }, [open, mode, initial?.id, initial?.title, initial?.slug]);

  const mutation = useMutation({
    mutationFn: () => {
      const cleanTitle = title.trim();
      const cleanSlug = slug.trim();
      if (mode === "create") {
        return createDocument(projectId, {
          title: cleanTitle,
          ...(cleanSlug ? { slug: cleanSlug } : {}),
        });
      }
      return updateDocument(projectId, initial!.id, {
        title: cleanTitle,
        ...(cleanSlug ? { slug: cleanSlug } : {}),
      });
    },
    onSuccess: (doc) => {
      setError(null);
      onSuccess(doc);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        setError(
          err.message || "A document with this slug already exists in this project.",
        );
        return;
      }
      setError(
        err instanceof ApiError ? err.message : "Could not save document.",
      );
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError("Document title is required.");
      return;
    }
    setError(null);
    mutation.mutate();
  }

  return (
    <Modal
      open={open}
      title={mode === "create" ? "New document" : "Edit document"}
      description={
        mode === "create"
          ? "Create an empty document and organize it into sections."
          : "Update the document title or URL slug."
      }
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="document-title-input"
            className="mb-1 block text-xs font-medium text-zinc-700"
          >
            Title
          </label>
          <input
            id="document-title-input"
            type="text"
            required
            value={title}
            onChange={(e) => {
              const nextTitle = e.target.value;
              setTitle(nextTitle);
              if (!slugTouched) {
                setSlug(slugify(nextTitle));
              }
            }}
            placeholder="API reference"
            className="h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
          />
        </div>

        <div>
          <label
            htmlFor="document-slug-input"
            className="mb-1 block text-xs font-medium text-zinc-700"
          >
            Slug
          </label>
          <input
            id="document-slug-input"
            type="text"
            value={slug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
            placeholder={slugify(title) || "api-reference"}
            className="h-9 w-full rounded-lg border border-stone-200 bg-white px-3 font-mono text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
          />
          <p className="mt-1 text-xs text-zinc-500">
            Optional. Automatically generated from the title if left blank.
          </p>
        </div>

        {error && <AlertBanner tone="error">{error}</AlertBanner>}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={mutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={mutation.isPending}
          >
            {mode === "create" ? "Create document" : "Save changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function DocumentsWorkspace({
  generateBanner,
  regenerateButton,
}: DocumentsWorkspaceProps) {
  const { project } = useOutletContext<{ project: ProjectOut }>();
  const { docId } = useParams<{ docId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const editable = canEdit(project.role);

  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [createDocOpen, setCreateDocOpen] = useState(false);
  const [editDocOpen, setEditDocOpen] = useState(false);
  const [deleteDocOpen, setDeleteDocOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [createSectionOpen, setCreateSectionOpen] = useState(false);
  const [editingSectionId, setEditingSectionId] = useState<string | null>(null);
  const [deletingSection, setDeletingSection] = useState<SectionOut | null>(null);
  const [historySection, setHistorySection] = useState<SectionOut | null>(null);
  const [highlightedSectionId, setHighlightedSectionId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const docsQuery = useQuery({
    queryKey: queryKeys.documents(project.id),
    queryFn: () => listDocuments(project.id),
  });

  const docs: DocumentListItem[] = docsQuery.data ?? [];

  useEffect(() => {
    if (!docsQuery.isLoading && !docId && docs.length > 0) {
      navigate(`/projects/${project.id}/docs/${docs[0].id}`, { replace: true });
    }
  }, [docsQuery.isLoading, docId, docs, navigate, project.id]);

  const activeDocId = docId ?? "";
  const docQuery = useQuery({
    queryKey: activeDocId
      ? queryKeys.document(project.id, activeDocId)
      : ["projects", project.id, "documents", "none"],
    queryFn: () => getDocument(project.id, activeDocId),
    enabled: Boolean(activeDocId),
  });

  const activeDoc = docQuery.data;

  const sortedSections = useMemo(() => {
    if (!activeDoc) return [];
    return [...activeDoc.sections].sort((a, b) => a.position - b.position);
  }, [activeDoc]);

  useEffect(() => {
    if (!activeDoc) return;
    const hash = location.hash;
    if (!hash || !hash.startsWith("#section-")) return;
    const targetId = hash.slice("#section-".length);
    const el = document.getElementById(`section-${targetId}`);
    if (!el) return;

    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    setHighlightedSectionId(targetId);
    const timer = window.setTimeout(() => {
      setHighlightedSectionId((curr) => (curr === targetId ? null : curr));
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [location.hash, activeDoc?.id, sortedSections.length]);

  // Keep history drawer section fresh if the doc updates (e.g., after restore)
  useEffect(() => {
    if (!historySection || !activeDoc) return;
    const fresh = activeDoc.sections.find((s) => s.id === historySection.id);
    if (fresh && fresh !== historySection) {
      setHistorySection(fresh);
    }
  }, [activeDoc, historySection]);

  const deleteDocMutation = useMutation({
    mutationFn: (id: string) => deleteDocument(project.id, id),
    onSuccess: async (_, deletedId) => {
      setDeleteDocOpen(false);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.documents(project.id),
      });
      queryClient.removeQueries({
        queryKey: queryKeys.document(project.id, deletedId),
      });
      const remaining = docs.filter((d) => d.id !== deletedId);
      if (remaining.length > 0) {
        navigate(`/projects/${project.id}/docs/${remaining[0].id}`, {
          replace: true,
        });
      } else {
        navigate(`/projects/${project.id}/docs`, { replace: true });
      }
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiError ? err.message : "Could not delete document.",
      );
      setDeleteDocOpen(false);
    },
  });

  const deleteSectionMutation = useMutation({
    mutationFn: (sectionId: string) => deleteSection(project.id, sectionId),
    onSuccess: async () => {
      setDeletingSection(null);
      if (activeDocId) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.document(project.id, activeDocId),
        });
      }
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiError ? err.message : "Could not delete section.",
      );
      setDeletingSection(null);
    },
  });

  const toggleSyncMutation = useMutation({
    mutationFn: (sec: SectionOut) =>
      updateSection(project.id, sec.id, {
        sync_mode: sec.sync_mode === "auto" ? "manual" : "auto",
      }),
    onSuccess: async () => {
      setActionError(null);
      if (activeDocId) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.document(project.id, activeDocId),
        });
      }
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiError ? err.message : "Could not update sync mode.",
      );
    },
  });

  const reorderMutation = useMutation({
    mutationFn: async ({
      first,
      second,
    }: {
      first: SectionOut;
      second: SectionOut;
    }) => {
      await Promise.all([
        updateSection(project.id, first.id, { position: second.position }),
        updateSection(project.id, second.id, { position: first.position }),
      ]);
    },
    onSuccess: async () => {
      setActionError(null);
      if (activeDocId) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.document(project.id, activeDocId),
        });
      }
    },
    onError: (err) => {
      setActionError(
        err instanceof ApiError ? err.message : "Could not reorder sections.",
      );
    },
  });

  const railContent = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-3">
        <span className="text-sm font-semibold text-zinc-900">Documents</span>
        <button
          type="button"
          onClick={() => setMobileRailOpen(false)}
          aria-label="Close document list"
          className="rounded p-1 text-zinc-500 hover:bg-stone-100 hover:text-zinc-900 lg:hidden"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>

      {editable && (
        <div className="flex flex-col gap-1.5 border-b border-stone-200 p-3">
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="w-full justify-start"
            onClick={() => {
              setMobileRailOpen(false);
              setCreateDocOpen(true);
            }}
          >
            <Plus className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            New document
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full justify-start"
            onClick={() => {
              setMobileRailOpen(false);
              setImportOpen(true);
            }}
          >
            <Upload className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            Import Markdown
          </Button>
        </div>
      )}

      <nav
        className="flex-1 space-y-0.5 overflow-y-auto p-2"
        aria-label="Documents list"
      >
        {docs.length === 0 ? (
          <p className="px-2 py-4 text-xs text-zinc-500">No documents yet.</p>
        ) : (
          docs.map((item) => {
            const isActive = item.id === activeDocId;
            return (
              <Link
                key={item.id}
                to={`/projects/${project.id}/docs/${item.id}`}
                onClick={() => setMobileRailOpen(false)}
                className={`block rounded-lg px-2.5 py-2 transition-colors ${
                  isActive
                    ? "bg-stone-100 text-zinc-900"
                    : "text-zinc-600 hover:bg-stone-50 hover:text-zinc-900"
                }`}
              >
                <span
                  className={`block truncate text-sm ${
                    isActive ? "font-medium" : "font-normal"
                  }`}
                >
                  {item.title}
                </span>
                <span className="mt-0.5 block truncate font-mono text-xs text-zinc-500">
                  {item.slug}
                </span>
              </Link>
            );
          })
        )}
      </nav>
    </div>
  );

  if (docsQuery.isLoading) {
    return <Spinner label="Loading documents" />;
  }

  if (docsQuery.isError) {
    return (
      <div className="p-6">
        <AlertBanner tone="error" title="Could not load documents">
          {docsQuery.error.message}
        </AlertBanner>
      </div>
    );
  }

  const nextPosition =
    sortedSections.length > 0
      ? sortedSections[sortedSections.length - 1].position + 1
      : 0;

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] min-w-0 flex-col lg:flex-row">
      {/* Desktop left document rail */}
      <aside className="hidden w-64 shrink-0 border-r border-stone-200 lg:flex lg:flex-col">
        {railContent}
      </aside>

      {/* Mobile collapsible document list drawer */}
      {mobileRailOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileRailOpen(false);
          }}
        >
          <div
            className="fixed inset-0 bg-zinc-900/30"
            onClick={() => setMobileRailOpen(false)}
          />
          <aside className="relative z-50 flex h-full w-64 max-w-[82vw] flex-col border-r border-stone-200 bg-white">
            {railContent}
          </aside>
        </div>
      )}

      {/* Main document surface */}
      <div className="min-w-0 flex-1">
        {/* Mobile document rail toggle bar */}
        <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-4 py-2.5 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileRailOpen(true)}
            aria-label="Open documents list"
            className="inline-flex h-8 items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-zinc-800 hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
          >
            <PanelLeft className="h-4 w-4 text-zinc-500" strokeWidth={1.5} />
            <span>Documents</span>
          </button>
          {activeDoc && (
            <span className="truncate font-mono text-xs text-zinc-500">
              {activeDoc.slug}
            </span>
          )}
        </div>

        <div className="mx-auto max-w-3xl px-4 py-6 sm:px-8 sm:py-8">
          {actionError && (
            <AlertBanner
              tone="error"
              className="mb-5"
              onDismiss={() => setActionError(null)}
            >
              {actionError}
            </AlertBanner>
          )}

          {docs.length === 0 ? (
            <div className="space-y-6">
              {project.github_repo_url && generateBanner && (
                <div>{generateBanner(project)}</div>
              )}
              <EmptyState
                icon={<FileText className="h-8 w-8" strokeWidth={1.5} />}
                title="No documents yet"
                description={
                  editable
                    ? "Create a blank document or import existing Markdown files to get started."
                    : "No documentation has been added to this project yet."
                }
                actions={
                  editable ? (
                    <>
                      <Button
                        type="button"
                        variant="primary"
                        onClick={() => setCreateDocOpen(true)}
                      >
                        <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                        Create document
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => setImportOpen(true)}
                      >
                        <Upload className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                        Import Markdown
                      </Button>
                    </>
                  ) : undefined
                }
              />
            </div>
          ) : !activeDocId || docQuery.isLoading ? (
            <Spinner label="Loading document" />
          ) : docQuery.isError ? (
            <AlertBanner tone="error" title="Could not load document">
              {docQuery.error.message}
            </AlertBanner>
          ) : activeDoc ? (
            <div className="space-y-8">
              <header className="flex flex-wrap items-start justify-between gap-4 border-b border-stone-200 pb-5">
                <div className="min-w-0">
                  <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
                    {activeDoc.title}
                  </h1>
                  <p className="mt-1 font-mono text-xs text-zinc-500">
                    {activeDoc.slug}
                  </p>
                </div>

                {editable && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setEditDocOpen(true)}
                    >
                      <Pencil className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setDeleteDocOpen(true)}
                      className="text-zinc-600 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                      Delete
                    </Button>
                  </div>
                )}
              </header>

              {sortedSections.length === 0 ? (
                <EmptyState
                  icon={<FileText className="h-7 w-7" strokeWidth={1.5} />}
                  title="This document has no sections"
                  description={
                    editable
                      ? "Add a section to start writing documentation."
                      : "No sections have been written yet."
                  }
                  actions={
                    editable ? (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => setCreateSectionOpen(true)}
                      >
                        <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                        Add section
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="space-y-8">
                  {sortedSections.map((sec, idx) => {
                    const isEditing = editingSectionId === sec.id;
                    const isHighlighted = highlightedSectionId === sec.id;

                    return (
                      <article
                        key={sec.id}
                        id={`section-${sec.id}`}
                        className={`scroll-mt-6 rounded-xl transition-colors ${
                          isHighlighted
                            ? "bg-teal-50/30 ring-2 ring-teal-700/40 p-3 -mx-3"
                            : ""
                        }`}
                      >
                        {isEditing ? (
                          <SectionEditor
                            projectId={project.id}
                            docId={activeDoc.id}
                            section={sec}
                            onCancel={() => setEditingSectionId(null)}
                            onSaved={() => setEditingSectionId(null)}
                          />
                        ) : (
                          <div className="space-y-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                                <SectionHeading level={sec.heading_level}>
                                  {sec.heading}
                                </SectionHeading>
                                <Badge tone="neutral" className="tabular-nums">
                                  v{sec.version}
                                </Badge>
                                {editable ? (
                                  <button
                                    type="button"
                                    onClick={() => toggleSyncMutation.mutate(sec)}
                                    disabled={toggleSyncMutation.isPending}
                                    aria-label={`Toggle sync mode for ${sec.heading}`}
                                    title={
                                      sec.sync_mode === "auto"
                                        ? "Switch to manual"
                                        : "Switch to auto-synced"
                                    }
                                    className="inline-flex items-center rounded-md border border-stone-200 bg-white px-2 py-0.5 transition-colors hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 disabled:opacity-50"
                                  >
                                    <SyncModeDot mode={sec.sync_mode} />
                                  </button>
                                ) : (
                                  <SyncModeDot mode={sec.sync_mode} />
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-label={`History for ${sec.heading}`}
                                  onClick={() => setHistorySection(sec)}
                                >
                                  <History
                                    className="h-4 w-4"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span className="hidden sm:inline">History</span>
                                </Button>

                                {editable && (
                                  <>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      aria-label={`Edit ${sec.heading}`}
                                      onClick={() => setEditingSectionId(sec.id)}
                                    >
                                      <Pencil
                                        className="h-4 w-4"
                                        strokeWidth={1.5}
                                        aria-hidden="true"
                                      />
                                      <span className="hidden sm:inline">Edit</span>
                                    </Button>

                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      aria-label={`Move ${sec.heading} up`}
                                      disabled={
                                        idx === 0 || reorderMutation.isPending
                                      }
                                      onClick={() =>
                                        reorderMutation.mutate({
                                          first: sec,
                                          second: sortedSections[idx - 1],
                                        })
                                      }
                                    >
                                      <ArrowUp
                                        className="h-4 w-4"
                                        strokeWidth={1.5}
                                        aria-hidden="true"
                                      />
                                    </Button>

                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      aria-label={`Move ${sec.heading} down`}
                                      disabled={
                                        idx === sortedSections.length - 1 ||
                                        reorderMutation.isPending
                                      }
                                      onClick={() =>
                                        reorderMutation.mutate({
                                          first: sec,
                                          second: sortedSections[idx + 1],
                                        })
                                      }
                                    >
                                      <ArrowDown
                                        className="h-4 w-4"
                                        strokeWidth={1.5}
                                        aria-hidden="true"
                                      />
                                    </Button>

                                    {project.github_repo_url &&
                                      regenerateButton?.(project, sec)}

                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      aria-label={`Delete ${sec.heading}`}
                                      onClick={() => setDeletingSection(sec)}
                                      className="text-zinc-500 hover:bg-red-50 hover:text-red-700"
                                    >
                                      <Trash2
                                        className="h-4 w-4"
                                        strokeWidth={1.5}
                                        aria-hidden="true"
                                      />
                                    </Button>
                                  </>
                                )}
                              </div>
                            </div>

                            <div className="pt-1">
                              <SafeMarkdown content={sec.content} />
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}

                  {editable && (
                    <div className="border-t border-stone-200 pt-5">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setCreateSectionOpen(true)}
                      >
                        <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                        Add section
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Modals & Drawers */}
      <DocumentFormModal
        open={createDocOpen}
        mode="create"
        projectId={project.id}
        onClose={() => setCreateDocOpen(false)}
        onSuccess={async (doc) => {
          await queryClient.invalidateQueries({
            queryKey: queryKeys.documents(project.id),
          });
          navigate(`/projects/${project.id}/docs/${doc.id}`);
        }}
      />

      {activeDoc && (
        <DocumentFormModal
          open={editDocOpen}
          mode="edit"
          projectId={project.id}
          initial={{
            id: activeDoc.id,
            title: activeDoc.title,
            slug: activeDoc.slug,
          }}
          onClose={() => setEditDocOpen(false)}
          onSuccess={async () => {
            await queryClient.invalidateQueries({
              queryKey: queryKeys.documents(project.id),
            });
            await queryClient.invalidateQueries({
              queryKey: queryKeys.document(project.id, activeDoc.id),
            });
          }}
        />
      )}

      <ImportMarkdownModal
        open={importOpen}
        projectId={project.id}
        onClose={() => setImportOpen(false)}
      />

      {activeDoc && (
        <CreateSectionModal
          open={createSectionOpen}
          projectId={project.id}
          docId={activeDoc.id}
          nextPosition={nextPosition}
          onClose={() => setCreateSectionOpen(false)}
        />
      )}

      <Modal
        open={deleteDocOpen}
        title="Delete document"
        description={
          activeDoc
            ? `Permanently delete "${activeDoc.title}" and all of its sections? This cannot be undone.`
            : undefined
        }
        onClose={() => {
          if (!deleteDocMutation.isPending) setDeleteDocOpen(false);
        }}
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setDeleteDocOpen(false)}
            disabled={deleteDocMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={deleteDocMutation.isPending}
            onClick={() => {
              if (activeDoc) deleteDocMutation.mutate(activeDoc.id);
            }}
          >
            Delete document
          </Button>
        </div>
      </Modal>

      <Modal
        open={Boolean(deletingSection)}
        title="Delete section"
        description={
          deletingSection
            ? `Permanently delete "${deletingSection.heading}"? This cannot be undone.`
            : undefined
        }
        onClose={() => {
          if (!deleteSectionMutation.isPending) setDeletingSection(null);
        }}
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setDeletingSection(null)}
            disabled={deleteSectionMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={deleteSectionMutation.isPending}
            onClick={() => {
              if (deletingSection) {
                deleteSectionMutation.mutate(deletingSection.id);
              }
            }}
          >
            Delete section
          </Button>
        </div>
      </Modal>

      <RevisionHistoryDrawer
        open={Boolean(historySection)}
        projectId={project.id}
        docId={activeDoc?.id ?? ""}
        section={historySection}
        canRestore={editable}
        onClose={() => setHistorySection(null)}
      />
    </div>
  );
}
