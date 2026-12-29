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
  ChevronDown,
  ChevronRight,
  FileText,
  History,
  Link2,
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
  Button,
  DS_INPUT,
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
      ? "text-[32px] font-semibold tracking-[-0.03em] text-white leading-[1.15]"
      : safeLevel === 2
        ? "text-[26px] sm:text-[28px] font-semibold tracking-[-0.025em] text-white leading-[1.2]"
        : safeLevel === 3
          ? "text-[20px] font-semibold tracking-[-0.02em] text-white leading-[1.3]"
          : "text-[17px] font-medium tracking-[-0.01em] text-white leading-[1.35]";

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
            className="mb-1 block text-xs font-medium text-ink-secondary"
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
            className={DS_INPUT}
          />
        </div>

        <div>
          <label
            htmlFor="document-slug-input"
            className="mb-1 block text-xs font-medium text-ink-secondary"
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
            className={`${DS_INPUT} font-mono text-xs`}
          />
          <p className="mt-1 text-xs text-ink-muted">
            Optional. Automatically generated from the title if left blank.
          </p>
        </div>

        {error && <AlertBanner tone="error">{error}</AlertBanner>}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-hairline-subtle pt-4">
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
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [sectionsExpanded, setSectionsExpanded] = useState(true);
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

  const activeSection = useMemo(
    () =>
      sortedSections.find((s) => s.id === selectedSectionId) ??
      sortedSections[0] ??
      null,
    [sortedSections, selectedSectionId],
  );

  const activeSectionIndex = activeSection
    ? sortedSections.findIndex((s) => s.id === activeSection.id)
    : -1;

  useEffect(() => {
    setSelectedSectionId(null);
    setSectionsExpanded(true);
  }, [activeDocId]);

  useEffect(() => {
    if (!activeDoc) return;
    const hash = location.hash;
    if (!hash || !hash.startsWith("#section-")) return;
    const targetId = hash.slice("#section-".length);
    setSelectedSectionId(targetId);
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

  function jumpToSection(sectionId: string) {
    setSelectedSectionId(sectionId);
    setMobileRailOpen(false);
    const el = document.getElementById(`section-${sectionId}`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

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
    <div className="flex h-full flex-col bg-black">
      <div className="flex items-center justify-between gap-2 px-5 pb-2.5 pt-6">
        <span className="text-[15px] font-semibold tracking-[-0.015em] text-white">
          Documents
        </span>
        <button
          type="button"
          onClick={() => setMobileRailOpen(false)}
          aria-label="Close document list"
          className="rounded-[4px] p-1 text-[#8f8f8f] hover:bg-white/[0.06] hover:text-white lg:hidden focus-visible:outline focus-visible:outline-1 focus-visible:outline-white"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>

      <nav
        className="flex-1 space-y-0.5 overflow-y-auto py-1"
        aria-label="Documents list"
      >
        {docs.length === 0 ? (
          <p className="px-5 py-4 text-[13.5px] text-[#8f8f8f]">No documents yet.</p>
        ) : (
          docs.map((item) => {
            const isActive = item.id === activeDocId;
            const showChevron = isActive && sortedSections.length > 0;
            return (
              <div key={item.id}>
                <div
                  className={`relative flex items-center transition-colors duration-[140ms] ${isActive
                    ? "before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[2px] before:bg-white"
                    : ""
                    }`}
                >
                  <Link
                    to={`/projects/${project.id}/docs/${item.id}`}
                    onClick={() => setMobileRailOpen(false)}
                    className={`min-w-0 flex-1 truncate py-1.5 pl-5 text-[14.5px] leading-[1.45] transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-white focus-visible:outline-offset-[-1px] ${showChevron ? "pr-2" : "pr-5"
                      } ${isActive
                        ? "font-medium text-white"
                        : "text-[#8f8f8f] hover:text-white"
                      }`}
                  >
                    {item.title}
                  </Link>
                  {showChevron && (
                    <button
                      type="button"
                      onClick={() => setSectionsExpanded((prev) => !prev)}
                      aria-expanded={sectionsExpanded}
                      aria-label={
                        sectionsExpanded ? "Collapse sections" : "Expand sections"
                      }
                      className="mr-3 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[#8f8f8f] transition-colors hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-white"
                    >
                      {sectionsExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>

                {showChevron && sectionsExpanded && (
                  <div className="mb-2 mt-1 space-y-0.5 pl-3.5">
                    {sortedSections.map((sec) => {
                      const isSelected = activeSection?.id === sec.id;
                      return (
                        <button
                          key={sec.id}
                          type="button"
                          onClick={() => jumpToSection(sec.id)}
                          className={`block w-full truncate py-1 pl-5 pr-4 text-left text-[13.5px] leading-[1.45] transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-white focus-visible:outline-offset-[-1px] ${isSelected
                            ? "font-medium text-white"
                            : "text-[#8f8f8f] hover:text-white"
                            }`}
                        >
                          {sec.heading}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </nav>

      {editable && (
        <div className="space-y-1.5 border-t border-white/[0.1] px-4 py-3.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start rounded-[4px] border border-white/[0.12] bg-[#0c0c0c] text-[#e5e5e5] hover:border-white/[0.28] hover:bg-[#161616] hover:text-white"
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
            variant="ghost"
            size="sm"
            className="w-full justify-start rounded-[4px] border border-transparent text-[#8f8f8f] hover:bg-white/[0.06] hover:text-white"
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

  const toolbarBtnClass =
    "h-7 rounded-[4px] border border-white/[0.12] bg-[#0c0c0c] px-2.5 text-xs text-[#d4d4d8] hover:border-white/[0.28] hover:bg-[#161616] hover:text-white";
  const toolbarIconBtnClass =
    "h-7 w-7 rounded-[4px] border border-white/[0.12] bg-[#0c0c0c] p-0 text-[#a1a1aa] hover:border-white/[0.28] hover:bg-[#161616] hover:text-white";

  return (
    <div className="flex min-h-screen min-w-0 flex-col bg-black lg:flex-row">
      {/* Desktop left document rail */}
      <aside className="hidden w-64 shrink-0 border-r border-white/[0.12] bg-black lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:overflow-y-auto">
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
            className="fixed inset-0 bg-black/85 backdrop-blur-[2px]"
            onClick={() => setMobileRailOpen(false)}
          />
          <aside className="relative z-50 flex h-full w-64 max-w-[82vw] flex-col border-r border-white/[0.12] bg-black">
            {railContent}
          </aside>
        </div>
      )}

      {/* Main document surface */}
      <div className="min-w-0 flex-1 bg-black">
        {/* Mobile document rail toggle bar */}
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.12] bg-black px-4 py-2.5 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileRailOpen(true)}
            aria-label="Open documents list"
            className="inline-flex h-8 items-center gap-2 rounded-[4px] border border-white/[0.14] bg-[#0c0c0c] px-2.5 text-xs font-medium text-[#e5e5e5] hover:border-white/[0.28] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-white"
          >
            <PanelLeft className="h-4 w-4 text-[#8f8f8f]" strokeWidth={1.5} />
            <span>Documents</span>
          </button>
          {activeDoc && (
            <span className="truncate font-mono text-xs text-[#8f8f8f]">
              {activeDoc.slug}
            </span>
          )}
        </div>

        <div className="mx-auto max-w-[880px] px-6 py-8 sm:px-12 sm:py-12 lg:px-16">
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
            <div>
              <header className="border-b border-white/[0.12] pb-5">
                <h1 className="text-[36px] font-semibold leading-[1.08] tracking-[-0.035em] text-white sm:text-[46px]">
                  {activeDoc.title}
                </h1>

                {(activeSection || editable) && (
                  <div
                    data-testid="doc-actions-bar"
                    className="mt-5 flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {activeSection && (
                        <>
                          {sortedSections.length > 1 && (
                            <select
                              aria-label="Target section"
                              value={activeSection.id}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                setSelectedSectionId(nextId);
                              }}
                              className="h-7 max-w-[210px] truncate rounded-[4px] border border-white/[0.14] bg-[#0c0c0c] px-2 text-xs text-[#e5e5e5] transition-colors hover:border-white/[0.28] focus:border-white/[0.4] focus-visible:outline focus-visible:outline-1 focus-visible:outline-white"
                            >
                              {sortedSections.map((sec) => (
                                <option
                                  key={sec.id}
                                  value={sec.id}
                                  className="bg-[#121212] text-white"
                                >
                                  {sec.heading}
                                </option>
                              ))}
                            </select>
                          )}

                          <span className="inline-flex h-7 items-center rounded-[4px] border border-white/[0.12] bg-[#0c0c0c] px-2 font-mono text-[11px] text-[#8f8f8f] tabular-nums">
                            v{activeSection.version}
                          </span>

                          {editable ? (
                            <button
                              type="button"
                              onClick={() => toggleSyncMutation.mutate(activeSection)}
                              disabled={toggleSyncMutation.isPending}
                              aria-label={`Toggle sync mode for ${activeSection.heading}`}
                              title={
                                activeSection.sync_mode === "auto"
                                  ? "Switch to manual"
                                  : "Switch to auto-synced"
                              }
                              className="inline-flex h-7 items-center rounded-[4px] border border-white/[0.12] bg-[#0c0c0c] px-2 transition-colors hover:border-white/[0.28] hover:bg-[#161616] focus-visible:outline focus-visible:outline-1 focus-visible:outline-white disabled:opacity-45"
                            >
                              <SyncModeDot mode={activeSection.sync_mode} />
                            </button>
                          ) : (
                            <span className="inline-flex h-7 items-center rounded-[4px] border border-white/[0.1] px-2">
                              <SyncModeDot mode={activeSection.sync_mode} />
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {activeSection && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`History for ${activeSection.heading}`}
                          onClick={() => setHistorySection(activeSection)}
                          className={toolbarBtnClass}
                        >
                          <History
                            className="h-3.5 w-3.5"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                          <span>History</span>
                        </Button>
                      )}

                      {editable && (
                        <>
                          {activeSection && (
                            <>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label={`Edit ${activeSection.heading}`}
                                onClick={() => {
                                  setEditingSectionId(activeSection.id);
                                  const el = document.getElementById(
                                    `section-${activeSection.id}`,
                                  );
                                  if (el && typeof el.scrollIntoView === "function") {
                                    el.scrollIntoView({
                                      behavior: "smooth",
                                      block: "start",
                                    });
                                  }
                                }}
                                className={toolbarBtnClass}
                              >
                                <Pencil
                                  className="h-3.5 w-3.5"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                                <span>Edit</span>
                              </Button>

                              {project.github_repo_url &&
                                regenerateButton?.(project, activeSection)}

                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label={`Move ${activeSection.heading} up`}
                                title="Move section up"
                                disabled={
                                  activeSectionIndex <= 0 ||
                                  reorderMutation.isPending
                                }
                                onClick={() =>
                                  reorderMutation.mutate({
                                    first: activeSection,
                                    second: sortedSections[activeSectionIndex - 1],
                                  })
                                }
                                className={toolbarIconBtnClass}
                              >
                                <ArrowUp
                                  className="h-3.5 w-3.5"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                              </Button>

                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label={`Move ${activeSection.heading} down`}
                                title="Move section down"
                                disabled={
                                  activeSectionIndex < 0 ||
                                  activeSectionIndex >= sortedSections.length - 1 ||
                                  reorderMutation.isPending
                                }
                                onClick={() =>
                                  reorderMutation.mutate({
                                    first: activeSection,
                                    second: sortedSections[activeSectionIndex + 1],
                                  })
                                }
                                className={toolbarIconBtnClass}
                              >
                                <ArrowDown
                                  className="h-3.5 w-3.5"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                              </Button>

                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label={`Delete ${activeSection.heading}`}
                                title="Delete section"
                                onClick={() => setDeletingSection(activeSection)}
                                className="h-7 w-7 rounded-[4px] border border-white/[0.12] bg-[#0c0c0c] p-0 text-[#a1a1aa] hover:border-status-danger-border hover:bg-status-danger-bg hover:text-status-danger-fg"
                              >
                                <Trash2
                                  className="h-3.5 w-3.5"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                              </Button>
                            </>
                          )}

                          <span
                            className="mx-0.5 h-4 w-px bg-white/[0.12]"
                            aria-hidden="true"
                          />

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setCreateSectionOpen(true)}
                            className={toolbarBtnClass}
                          >
                            <Plus
                              className="h-3.5 w-3.5"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                            <span>Add section</span>
                          </Button>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label="Edit document"
                            title="Rename or edit document slug"
                            onClick={() => setEditDocOpen(true)}
                            className={toolbarIconBtnClass}
                          >
                            <Pencil
                              className="h-3.5 w-3.5"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                          </Button>

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label="Delete document"
                            title="Delete document"
                            onClick={() => setDeleteDocOpen(true)}
                            className="h-7 w-7 rounded-[4px] border border-white/[0.12] bg-[#0c0c0c] p-0 text-[#a1a1aa] hover:border-status-danger-border hover:bg-status-danger-bg hover:text-status-danger-fg"
                          >
                            <Trash2
                              className="h-3.5 w-3.5"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </header>

              {sortedSections.length === 0 ? (
                <div className="mt-9">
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
                </div>
              ) : (
                <div className="mt-9 space-y-12">
                  {sortedSections.map((sec) => {
                    const isEditing = editingSectionId === sec.id;
                    const isHighlighted = highlightedSectionId === sec.id;

                    return (
                      <article
                        key={sec.id}
                        id={`section-${sec.id}`}
                        className="scroll-mt-20"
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
                          <div>
                            <div
                              className={`group relative mb-4 flex items-center gap-2 ${isHighlighted
                                ? "border-l-2 border-white pl-3 -ml-3.5"
                                : ""
                                }`}
                            >
                              <a
                                href={`#section-${sec.id}`}
                                onClick={() => setSelectedSectionId(sec.id)}
                                aria-label={`Link to ${sec.heading}`}
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[#555555] transition-colors hover:text-[#cccccc] sm:-ml-8"
                              >
                                <Link2
                                  className="h-4 w-4"
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                />
                              </a>
                              <div
                                onClick={() => setSelectedSectionId(sec.id)}
                                className="cursor-pointer"
                              >
                                <SectionHeading level={sec.heading_level}>
                                  {sec.heading}
                                </SectionHeading>
                              </div>
                            </div>

                            <SafeMarkdown content={sec.content} />
                          </div>
                        )}
                      </article>
                    );
                  })}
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
