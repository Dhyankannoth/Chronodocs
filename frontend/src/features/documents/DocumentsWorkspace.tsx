import {
  useEffect,
  useMemo,
  useRef,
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
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileText,
  Folder,
  FolderOpen,
  History,
  Link2,
  PanelLeft,
  Pencil,
  Plus,
  SlidersHorizontal,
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
} from "../../components/ui";
import { canEdit } from "../../lib/rbac";
import { buildDocTree, type DocTreeNode } from "./docTree";
import { ImportMarkdownModal } from "./ImportMarkdownModal";
import { RevisionHistoryDrawer } from "./RevisionHistoryDrawer";
import { SafeMarkdown } from "./SafeMarkdown";
import { CreateSectionModal, SectionEditor } from "./SectionEditor";

export interface DocumentsWorkspaceProps {
  generateBanner?: (project: ProjectOut) => ReactNode;
  regenerateButton?: (project: ProjectOut, section: SectionOut) => ReactNode;
}

type DocThemeId =
  | "obsidian"
  | "midnight"
  | "slate"
  | "nord"
  | "dusk"
  | "forest"
  | "mist"
  | "paper"
  | "sepia";

const DOC_THEME_STORAGE_KEY = "chronodoc.docs.theme";

const DOC_THEMES: {
  id: DocThemeId;
  label: string;
  hint: string;
  group: "dark" | "light";
  swatchBg: string;
  swatchInk: string;
}[] = [
    {
      id: "obsidian",
      label: "Obsidian",
      hint: "Pure black",
      group: "dark",
      swatchBg: "#000000",
      swatchInk: "#e5e5e5",
    },
    {
      id: "midnight",
      label: "Midnight",
      hint: "Rich navy",
      group: "dark",
      swatchBg: "#0f1a2e",
      swatchInk: "#dce6f5",
    },
    {
      id: "slate",
      label: "Slate",
      hint: "Cool charcoal",
      group: "dark",
      swatchBg: "#1e232b",
      swatchInk: "#e2e5ea",
    },
    {
      id: "nord",
      label: "Nordic",
      hint: "Arctic blue-grey",
      group: "dark",
      swatchBg: "#242b38",
      swatchInk: "#dce3ef",
    },
    {
      id: "dusk",
      label: "Dusk",
      hint: "Warm espresso",
      group: "dark",
      swatchBg: "#221d19",
      swatchInk: "#e8ddd0",
    },
    {
      id: "forest",
      label: "Pine",
      hint: "Deep spruce",
      group: "dark",
      swatchBg: "#15221e",
      swatchInk: "#d5e5df",
    },
    {
      id: "mist",
      label: "Mist",
      hint: "Cool silver",
      group: "light",
      swatchBg: "#dfe4ec",
      swatchInk: "#243042",
    },
    {
      id: "paper",
      label: "Warm Paper",
      hint: "Soft stone",
      group: "light",
      swatchBg: "#ece7dd",
      swatchInk: "#2c2b28",
    },
    {
      id: "sepia",
      label: "Sepia",
      hint: "Classic book",
      group: "light",
      swatchBg: "#e7dcc8",
      swatchInk: "#3b2f23",
    },
  ];

function isValidDocTheme(value: string | null): value is DocThemeId {
  return DOC_THEMES.some((preset) => preset.id === value);
}

function useDocTheme(): [DocThemeId, (next: DocThemeId) => void] {
  const [theme, setTheme] = useState<DocThemeId>(() => {
    if (typeof window === "undefined") return "obsidian";
    try {
      const saved = window.localStorage.getItem(DOC_THEME_STORAGE_KEY);
      return isValidDocTheme(saved) ? saved : "obsidian";
    } catch {
      return "obsidian";
    }
  });

  function updateTheme(next: DocThemeId) {
    setTheme(next);
    try {
      window.localStorage.setItem(DOC_THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors (private mode, quota)
    }
  }

  return [theme, updateTheme];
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
      ? "text-[32px] font-semibold tracking-[-0.03em] text-[var(--doc-heading,#ffffff)] leading-[1.15]"
      : safeLevel === 2
        ? "text-[26px] sm:text-[28px] font-semibold tracking-[-0.025em] text-[var(--doc-heading,#ffffff)] leading-[1.2]"
        : safeLevel === 3
          ? "text-[20px] font-semibold tracking-[-0.02em] text-[var(--doc-heading,#ffffff)] leading-[1.3]"
          : "text-[17px] font-medium tracking-[-0.01em] text-[var(--doc-heading,#ffffff)] leading-[1.35]";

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
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const scrollLockUntilRef = useRef<number>(0);
  const railNavRef = useRef<HTMLElement | null>(null);
  const sectionBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [docTheme, setDocTheme] = useDocTheme();
  const activeTheme =
    DOC_THEMES.find((preset) => preset.id === docTheme) ?? DOC_THEMES[0];
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  const themeCloseTimerRef = useRef<number | null>(null);
  const themeIsOpenRef = useRef(false);
  const themeOpenedByHoverRef = useRef(false);

  function cancelCloseThemeMenu() {
    if (themeCloseTimerRef.current !== null) {
      window.clearTimeout(themeCloseTimerRef.current);
      themeCloseTimerRef.current = null;
    }
  }

  function closeThemeMenu() {
    cancelCloseThemeMenu();
    themeIsOpenRef.current = false;
    themeOpenedByHoverRef.current = false;
    setThemeMenuOpen(false);
  }

  function openThemeMenu() {
    cancelCloseThemeMenu();
    if (!themeIsOpenRef.current) {
      themeIsOpenRef.current = true;
      themeOpenedByHoverRef.current = true;
      setThemeMenuOpen(true);
    }
  }

  function scheduleCloseThemeMenu() {
    if (!themeOpenedByHoverRef.current) return;
    cancelCloseThemeMenu();
    themeCloseTimerRef.current = window.setTimeout(() => {
      themeIsOpenRef.current = false;
      themeOpenedByHoverRef.current = false;
      setThemeMenuOpen(false);
      themeCloseTimerRef.current = null;
    }, 160);
  }

  function toggleThemeMenuOnClick() {
    cancelCloseThemeMenu();
    if (!themeIsOpenRef.current || themeOpenedByHoverRef.current) {
      themeIsOpenRef.current = true;
      themeOpenedByHoverRef.current = false;
      setThemeMenuOpen(true);
    } else {
      themeIsOpenRef.current = false;
      themeOpenedByHoverRef.current = false;
      setThemeMenuOpen(false);
    }
  }

  useEffect(() => {
    return () => cancelCloseThemeMenu();
  }, []);

  useEffect(() => {
    if (!themeMenuOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") closeThemeMenu();
    }
    function handlePointerDown(event: MouseEvent) {
      if (
        themeMenuRef.current &&
        !themeMenuRef.current.contains(event.target as Node)
      ) {
        closeThemeMenu();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [themeMenuOpen]);

  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const isOpenRef = useRef(false);
  const openedByHoverRef = useRef(false);

  function cancelCloseOptions() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function closeOptions() {
    cancelCloseOptions();
    isOpenRef.current = false;
    openedByHoverRef.current = false;
    setOptionsOpen(false);
  }

  function openOptions() {
    cancelCloseOptions();
    if (!isOpenRef.current) {
      isOpenRef.current = true;
      openedByHoverRef.current = true;
      setOptionsOpen(true);
    }
  }

  function scheduleCloseOptions() {
    if (!openedByHoverRef.current) return;
    cancelCloseOptions();
    closeTimerRef.current = window.setTimeout(() => {
      isOpenRef.current = false;
      openedByHoverRef.current = false;
      setOptionsOpen(false);
      closeTimerRef.current = null;
    }, 160);
  }

  function toggleOptionsOnClick() {
    cancelCloseOptions();
    if (!isOpenRef.current || openedByHoverRef.current) {
      isOpenRef.current = true;
      openedByHoverRef.current = false;
      setOptionsOpen(true);
    } else {
      isOpenRef.current = false;
      openedByHoverRef.current = false;
      setOptionsOpen(false);
    }
  }

  useEffect(() => {
    return () => cancelCloseOptions();
  }, []);

  useEffect(() => {
    if (!optionsOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") closeOptions();
    }
    function handlePointerDown(event: MouseEvent) {
      if (
        optionsRef.current &&
        !optionsRef.current.contains(event.target as Node)
      ) {
        closeOptions();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [optionsOpen]);

  const docsQuery = useQuery({
    queryKey: queryKeys.documents(project.id),
    queryFn: () => listDocuments(project.id),
  });

  const docs: DocumentListItem[] = docsQuery.data ?? [];
  const docTree = useMemo(() => buildDocTree(docs), [docs]);

  useEffect(() => {
    if (!docsQuery.isLoading && !docId && docTree.orderedDocs.length > 0) {
      navigate(`/projects/${project.id}/docs/${docTree.orderedDocs[0].id}`, {
        replace: true,
      });
    }
  }, [docsQuery.isLoading, docId, docTree.orderedDocs, navigate, project.id]);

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
    closeOptions();
  }, [activeDocId]);

  useEffect(() => {
    if (!activeDocId) return;
    const ancestors = docTree.folderPathsByDocId[activeDocId];
    if (!ancestors || ancestors.length === 0) return;
    setCollapsedFolders((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const path of ancestors) {
        if (next[path]) {
          delete next[path];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeDocId, docTree.folderPathsByDocId]);

  useEffect(() => {
    if (!activeDoc) return;
    const hash = location.hash;
    if (!hash || !hash.startsWith("#section-")) return;
    const targetId = hash.slice("#section-".length);
    scrollLockUntilRef.current = Date.now() + 700;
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
    scrollLockUntilRef.current = Date.now() + 700;
    setSelectedSectionId(sectionId);
    setMobileRailOpen(false);
    const el = document.getElementById(`section-${sectionId}`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // Scrollspy: auto-track the section currently in view while scrolling
  useEffect(() => {
    if (sortedSections.length === 0 || editingSectionId) return;
    let rafId: number | null = null;

    function detectActiveSection() {
      rafId = null;
      if (Date.now() < scrollLockUntilRef.current) return;

      const scrollY = window.scrollY;
      const docHeight = document.documentElement.scrollHeight;
      const viewportH = window.innerHeight;

      let nextId = sortedSections[0].id;
      if (scrollY <= 16) {
        nextId = sortedSections[0].id;
      } else if (
        docHeight > viewportH + 16 &&
        viewportH + scrollY >= docHeight - 24
      ) {
        nextId = sortedSections[sortedSections.length - 1].id;
      } else {
        const activationLine = 140;
        for (const sec of sortedSections) {
          const el = document.getElementById(`section-${sec.id}`);
          if (!el) continue;
          if (el.getBoundingClientRect().top <= activationLine) {
            nextId = sec.id;
          } else {
            break;
          }
        }
      }

      setSelectedSectionId((prev) => (prev === nextId ? prev : nextId));
    }

    function scheduleDetect() {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(detectActiveSection);
    }

    window.addEventListener("scroll", scheduleDetect, { passive: true });
    window.addEventListener("resize", scheduleDetect, { passive: true });
    return () => {
      window.removeEventListener("scroll", scheduleDetect);
      window.removeEventListener("resize", scheduleDetect);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [sortedSections, editingSectionId]);

  // Keep the active section button visible inside the scrollable rail without scrolling window
  useEffect(() => {
    const activeId = activeSection?.id;
    const nav = railNavRef.current;
    if (!activeId || !nav) return;
    if (nav.scrollHeight <= nav.clientHeight) return;

    const btn = sectionBtnRefs.current[activeId];
    if (!btn) return;

    const navRect = nav.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const pad = 16;

    if (btnRect.top < navRect.top + pad) {
      nav.scrollTop -= navRect.top + pad - btnRect.top;
    } else if (btnRect.bottom > navRect.bottom - pad) {
      nav.scrollTop += btnRect.bottom - (navRect.bottom - pad);
    }
  }, [activeSection?.id]);

  function toggleFolder(path: string) {
    setCollapsedFolders((prev) => {
      const next = { ...prev };
      if (next[path]) {
        delete next[path];
      } else {
        next[path] = true;
      }
      return next;
    });
  }

  const allFoldersCollapsed =
    docTree.allFolderPaths.length > 0 &&
    docTree.allFolderPaths.every((path) => Boolean(collapsedFolders[path]));

  function toggleAllFolders() {
    if (allFoldersCollapsed) {
      setCollapsedFolders({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const path of docTree.allFolderPaths) {
      next[path] = true;
    }
    setCollapsedFolders(next);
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
      const remaining = docTree.orderedDocs.filter((d) => d.id !== deletedId);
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

  const activeFolderSet = useMemo(() => {
    const ancestors = activeDocId
      ? (docTree.folderPathsByDocId[activeDocId] ?? [])
      : [];
    return new Set(ancestors);
  }, [activeDocId, docTree.folderPathsByDocId]);

  function renderTreeNodes(nodes: DocTreeNode[], depth: number): ReactNode {
    return nodes.map((node) => {
      if (node.kind === "folder") {
        const isCollapsed = Boolean(collapsedFolders[node.path]);
        const containsActive = activeFolderSet.has(node.path);
        return (
          <div key={`folder:${node.path}`} className={depth === 0 ? "mt-0.5 first:mt-0" : ""}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              aria-expanded={!isCollapsed}
              className="group flex h-8 w-full items-center gap-1.5 rounded-[6px] px-2 text-left text-[13px] transition-colors duration-[140ms] hover:bg-[var(--doc-rail-hover)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading)] focus-visible:outline-offset-[-1px]"
            >
              <ChevronRight
                className={`h-3.5 w-3.5 shrink-0 text-[var(--doc-muted)] transition-transform duration-[150ms] ${isCollapsed ? "" : "rotate-90"
                  }`}
                strokeWidth={1.5}
                aria-hidden="true"
              />
              {isCollapsed ? (
                <Folder
                  className="h-3.5 w-3.5 shrink-0 text-[var(--doc-muted)]"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              ) : (
                <FolderOpen
                  className={`h-3.5 w-3.5 shrink-0 ${containsActive
                      ? "text-[var(--doc-heading)]"
                      : "text-[var(--doc-muted)]"
                    }`}
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              )}
              <span
                className={`min-w-0 flex-1 truncate font-medium ${containsActive
                    ? "text-[var(--doc-heading)]"
                    : "text-[var(--doc-text)]"
                  }`}
              >
                {node.name}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-[var(--doc-muted)] tabular-nums">
                {node.docCount}
              </span>
            </button>

            {!isCollapsed && node.children.length > 0 && (
              <div className="ml-[13px] mt-0.5 space-y-0.5 border-l border-[var(--doc-border-subtle)] pl-2">
                {renderTreeNodes(node.children, depth + 1)}
              </div>
            )}
          </div>
        );
      }

      const { doc } = node;
      const isActive = doc.id === activeDocId;
      const showChevron = isActive && sortedSections.length > 0;
      return (
        <div key={`file:${doc.id}`}>
          <div
            className={`group relative flex items-center rounded-[6px] transition-colors duration-[140ms] ${isActive
                ? "bg-[var(--doc-rail-active)] before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[2px] before:rounded-full before:bg-[var(--doc-heading)]"
                : "hover:bg-[var(--doc-rail-hover)]"
              }`}
          >
            <Link
              to={`/projects/${project.id}/docs/${doc.id}`}
              title={doc.title}
              onClick={() => setMobileRailOpen(false)}
              className={`flex min-w-0 flex-1 items-center gap-2 rounded-[6px] py-1.5 pl-2.5 text-[13px] leading-[1.4] transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading)] focus-visible:outline-offset-[-1px] ${showChevron ? "pr-1" : "pr-2.5"
                }`}
            >
              <FileText
                className={`h-3.5 w-3.5 shrink-0 transition-colors duration-[140ms] ${isActive
                    ? "text-[var(--doc-heading)]"
                    : "text-[var(--doc-muted)] opacity-75 group-hover:opacity-100"
                  }`}
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span
                className={`min-w-0 truncate ${isActive
                    ? "font-medium text-[var(--doc-heading)]"
                    : "text-[var(--doc-muted)] group-hover:text-[var(--doc-heading)]"
                  }`}
              >
                {node.name}
              </span>
            </Link>
            {showChevron && (
              <button
                type="button"
                onClick={() => setSectionsExpanded((prev) => !prev)}
                aria-expanded={sectionsExpanded}
                aria-label={
                  sectionsExpanded ? "Collapse sections" : "Expand sections"
                }
                className="mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--doc-muted)] transition-colors hover:text-[var(--doc-heading)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading)]"
              >
                {sectionsExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                )}
              </button>
            )}
          </div>

          {showChevron && sectionsExpanded && (
            <div className="my-1.5 ml-[13px] space-y-0.5 border-l border-[var(--doc-border)] pl-3">
              {sortedSections.map((sec) => {
                const isSelected = activeSection?.id === sec.id;
                return (
                  <button
                    key={sec.id}
                    ref={(el) => {
                      sectionBtnRefs.current[sec.id] = el;
                    }}
                    type="button"
                    aria-current={isSelected ? "location" : undefined}
                    onClick={() => jumpToSection(sec.id)}
                    className={`relative block w-full truncate rounded-[4px] py-1 pr-2 text-left text-[12.5px] leading-[1.4] transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading)] focus-visible:outline-offset-[-1px] ${sec.heading_level >= 3 ? "pl-3" : "pl-1.5"
                      } ${isSelected
                        ? "font-medium text-[var(--doc-heading)] before:absolute before:-left-[13px] before:top-1 before:bottom-1 before:w-[2px] before:bg-[var(--doc-heading)]"
                        : "text-[var(--doc-muted)] hover:text-[var(--doc-heading)]"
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
    });
  }

  const railContent = (
    <div className="flex h-full flex-col bg-[var(--doc-rail-bg)] text-[var(--doc-text)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--doc-border-subtle)] px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--doc-heading)]">
            Documents
          </span>
          {docs.length > 0 && (
            <span className="font-mono text-[11px] text-[var(--doc-muted)] tabular-nums">
              {docs.length}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {docTree.allFolderPaths.length > 0 && (
            <button
              type="button"
              onClick={toggleAllFolders}
              aria-label={
                allFoldersCollapsed ? "Expand all folders" : "Collapse all folders"
              }
              title={
                allFoldersCollapsed ? "Expand all folders" : "Collapse all folders"
              }
              className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--doc-muted)] transition-colors duration-[140ms] hover:bg-[var(--doc-rail-hover)] hover:text-[var(--doc-heading)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading)]"
            >
              {allFoldersCollapsed ? (
                <ChevronsUpDown className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <ChevronsDownUp className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMobileRailOpen(false)}
            aria-label="Close document list"
            className="inline-flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--doc-muted)] transition-colors hover:bg-[var(--doc-rail-hover)] hover:text-[var(--doc-heading)] lg:hidden focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading)]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <nav
        ref={railNavRef}
        className="doc-rail-scroll flex-1 space-y-0.5 overflow-y-auto px-2.5 py-2.5"
        aria-label="Documents list"
      >
        {docs.length === 0 ? (
          <p className="px-2 py-4 text-[13px] text-[var(--doc-muted)]">
            No documents yet.
          </p>
        ) : (
          renderTreeNodes(docTree.nodes, 0)
        )}
      </nav>

      {editable && (
        <div className="space-y-1.5 border-t border-[var(--doc-border-subtle)] px-3 py-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start rounded-[6px] border border-[var(--doc-control-border)] bg-[var(--doc-control-bg)] text-[var(--doc-control-text)] hover:border-[var(--doc-control-hover-border)] hover:bg-[var(--doc-control-hover-bg)] hover:text-[var(--doc-heading)]"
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
            className="w-full justify-start rounded-[6px] border border-transparent text-[var(--doc-muted)] hover:bg-[var(--doc-rail-hover)] hover:text-[var(--doc-heading)]"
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

  const menuRowBtnClass =
    "flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2.5 text-[13px] font-normal text-[#ededed] transition-colors duration-[150ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-white/[0.06] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40";
  const menuDangerRowClass =
    "flex h-8 w-full items-center gap-2.5 rounded-[6px] px-2.5 text-[13px] font-normal text-[#e5484d] transition-colors duration-[150ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-[#e5484d]/10 hover:text-[#f27175] focus-visible:outline focus-visible:outline-1 focus-visible:outline-white";

  return (
    <div
      data-doc-theme={docTheme}
      className="doc-viewer-surface flex min-h-screen min-w-0 flex-col lg:flex-row"
    >
      {/* Desktop left document rail */}
      <aside
        data-testid="doc-rail"
        data-doc-theme={docTheme}
        className="hidden w-[272px] shrink-0 border-r border-[var(--doc-border)] bg-[var(--doc-rail-bg)] transition-[background-color,border-color] duration-[180ms] lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col"
      >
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
            className="fixed inset-0 bg-black/80 backdrop-blur-[2px]"
            onClick={() => setMobileRailOpen(false)}
          />
          <aside className="relative z-50 flex h-full w-[280px] max-w-[84vw] flex-col border-r border-[var(--doc-border)] bg-[var(--doc-rail-bg)]">
            {railContent}
          </aside>
        </div>
      )}

      {/* Main document surface */}
      <div
        data-testid="doc-viewer-surface"
        data-doc-theme={docTheme}
        className="doc-viewer-surface min-w-0 flex-1"
      >
        {/* Mobile document rail toggle bar */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--doc-border)] bg-[var(--doc-rail-bg)] px-4 py-2.5 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileRailOpen(true)}
            aria-label="Open documents list"
            className="inline-flex h-8 items-center gap-2 rounded-[6px] border border-[var(--doc-control-border)] bg-[var(--doc-control-bg)] px-2.5 text-xs font-medium text-[var(--doc-control-text)] transition-colors hover:border-[var(--doc-control-hover-border)] hover:bg-[var(--doc-control-hover-bg)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading)]"
          >
            <PanelLeft className="h-4 w-4 text-[var(--doc-muted)]" strokeWidth={1.5} />
            <span>Documents</span>
          </button>
          {activeDoc && (
            <span className="truncate font-mono text-xs text-[var(--doc-muted)]">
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
              <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--doc-border,rgba(255,255,255,0.12))] pb-5">
                <h1 className="min-w-0 flex-1 text-[36px] font-semibold leading-[1.08] tracking-[-0.035em] text-[var(--doc-heading,#ffffff)] sm:text-[46px]">
                  {activeDoc.title}
                </h1>

                <div className="flex shrink-0 items-center gap-2 pt-1">
                  <div
                    ref={themeMenuRef}
                    onMouseEnter={openThemeMenu}
                    onMouseLeave={scheduleCloseThemeMenu}
                    onFocusCapture={cancelCloseThemeMenu}
                    className="relative shrink-0"
                  >
                    <button
                      type="button"
                      aria-label="Reading theme"
                      aria-haspopup="menu"
                      aria-expanded={themeMenuOpen}
                      onClick={toggleThemeMenuOnClick}
                      className="inline-flex h-8 items-center gap-2 rounded-[6px] border border-[var(--doc-control-border,rgba(255,255,255,0.10))] bg-[var(--doc-control-bg,#111112)] px-3 text-[13px] font-medium text-[var(--doc-control-text,#e4e4e7)] transition-[background-color,border-color,color] duration-[150ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-[var(--doc-control-hover-border,rgba(255,255,255,0.20))] hover:bg-[var(--doc-control-hover-bg,#19191b)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading,#ffffff)] focus-visible:outline-offset-2"
                    >
                      <span
                        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-current/25"
                        style={{ backgroundColor: activeTheme.swatchBg }}
                        aria-hidden="true"
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: activeTheme.swatchInk }}
                        />
                      </span>
                      <span>Theme</span>
                    </button>

                    <div
                      data-testid="doc-theme-popup"
                      role="menu"
                      aria-label="Reading theme presets"
                      className={`absolute right-0 top-full z-30 pt-2 transition-[opacity,transform] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${themeMenuOpen
                          ? "pointer-events-auto translate-y-0 opacity-100"
                          : "pointer-events-none translate-y-1.5 opacity-0"
                        }`}
                    >
                      <div className="max-h-[420px] w-[244px] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-[10px] border border-white/[0.10] bg-[#111112] p-1 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.85)]">
                        {(["dark", "light"] as const).map((group) => (
                          <div
                            key={group}
                            className={
                              group === "light"
                                ? "mt-1 border-t border-white/[0.08] pt-1"
                                : ""
                            }
                          >
                            <p className="px-2.5 pb-1 pt-1.5 text-[12px] font-normal text-[#85858b]">
                              {group === "dark" ? "Dark" : "Light"}
                            </p>
                            {DOC_THEMES.filter((p) => p.group === group).map(
                              (preset) => {
                                const active = docTheme === preset.id;
                                return (
                                  <button
                                    key={preset.id}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={active}
                                    onClick={() => {
                                      setDocTheme(preset.id);
                                      closeThemeMenu();
                                    }}
                                    className={`flex w-full items-center justify-between gap-2.5 rounded-[6px] px-2.5 py-2 text-left text-[13px] transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-white ${active
                                        ? "bg-white/[0.08] text-white"
                                        : "text-[#d4d4d8] hover:bg-white/[0.05] hover:text-white"
                                      }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-2.5">
                                      <span
                                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/25"
                                        style={{
                                          backgroundColor: preset.swatchBg,
                                        }}
                                        aria-hidden="true"
                                      >
                                        <span
                                          className="h-1.5 w-1.5 rounded-full"
                                          style={{
                                            backgroundColor: preset.swatchInk,
                                          }}
                                        />
                                      </span>
                                      <span className="min-w-0">
                                        <span className="block truncate font-medium leading-tight">
                                          {preset.label}
                                        </span>
                                        <span className="block truncate text-[11px] leading-tight text-[#85858b]">
                                          {preset.hint}
                                        </span>
                                      </span>
                                    </span>
                                    {active && (
                                      <Check
                                        className="h-3.5 w-3.5 shrink-0 text-white"
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                      />
                                    )}
                                  </button>
                                );
                              },
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {(activeSection || editable) && (
                    <div
                      ref={optionsRef}
                      data-testid="doc-actions-bar"
                      onMouseEnter={openOptions}
                      onMouseLeave={scheduleCloseOptions}
                      onFocusCapture={cancelCloseOptions}
                      className="relative shrink-0"
                    >
                      <button
                        type="button"
                        aria-haspopup="true"
                        aria-expanded={optionsOpen}
                        onClick={toggleOptionsOnClick}
                        className="group inline-flex h-8 items-center gap-2 rounded-[6px] border border-[var(--doc-control-border,rgba(255,255,255,0.10))] bg-[var(--doc-control-bg,#111112)] px-3 text-[13px] font-medium text-[var(--doc-control-text,#e4e4e7)] transition-[background-color,border-color,color,transform] duration-[150ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-[var(--doc-control-hover-border,rgba(255,255,255,0.20))] hover:bg-[var(--doc-control-hover-bg,#19191b)] active:scale-[0.98] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--doc-heading,#ffffff)] focus-visible:outline-offset-2"
                      >
                        <SlidersHorizontal
                          className="h-4 w-4 text-[var(--doc-muted,#8f8f8f)] transition-colors duration-[150ms]"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                        <span>Options</span>
                      </button>

                      <div
                        data-testid="doc-options-popup"
                        className={`absolute right-0 top-full z-30 pt-2 transition-[opacity,transform] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${optionsOpen
                          ? "pointer-events-auto translate-y-0 opacity-100"
                          : "pointer-events-none translate-y-1.5 opacity-0"
                          }`}
                      >
                        <div className="w-[264px] max-w-[calc(100vw-2rem)] rounded-[10px] border border-white/[0.10] bg-[#111112] shadow-[0_12px_32px_-8px_rgba(0,0,0,0.85)]">
                          {activeSection && (
                            <>
                              <div className="px-3 pb-2.5 pt-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[12px] font-normal text-[#85858b]">
                                    Section
                                  </span>
                                  <span className="font-mono text-[12px] text-[#85858b] tabular-nums">
                                    v{activeSection.version}
                                  </span>
                                </div>

                                {sortedSections.length > 1 && (
                                  <div className="relative mt-2">
                                    <select
                                      aria-label="Target section"
                                      value={activeSection.id}
                                      onChange={(e) => {
                                        scrollLockUntilRef.current = Date.now() + 700;
                                        setSelectedSectionId(e.target.value);
                                      }}
                                      className="h-8 w-full appearance-none truncate rounded-[6px] border border-white/[0.10] bg-[#19191b] pl-2.5 pr-8 text-[13px] font-normal text-[#ededed] transition-colors duration-[150ms] hover:border-white/[0.18] focus:border-white/[0.28] focus:outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white"
                                    >
                                      {sortedSections.map((sec) => (
                                        <option
                                          key={sec.id}
                                          value={sec.id}
                                          className="bg-[#141415] text-[#ededed]"
                                        >
                                          {sec.heading}
                                        </option>
                                      ))}
                                    </select>
                                    <ChevronDown
                                      className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-[#85858b]"
                                      strokeWidth={1.5}
                                      aria-hidden="true"
                                    />
                                  </div>
                                )}
                              </div>

                              <div className="border-t border-white/[0.08] p-1">
                                {editable ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      toggleSyncMutation.mutate(activeSection)
                                    }
                                    disabled={toggleSyncMutation.isPending}
                                    aria-label={`Toggle sync mode for ${activeSection.heading}`}
                                    title={
                                      activeSection.sync_mode === "auto"
                                        ? "Switch to manual"
                                        : "Switch to auto-synced"
                                    }
                                    className={`${menuRowBtnClass} justify-between`}
                                  >
                                    <span className="inline-flex items-center gap-2.5">
                                      <span
                                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
                                        aria-hidden="true"
                                      >
                                        <span
                                          className={`h-2 w-2 rounded-full ${activeSection.sync_mode === "auto"
                                            ? "bg-[#2dd4bf]"
                                            : "bg-[#71717a]"
                                            }`}
                                        />
                                      </span>
                                      <span>Sync mode</span>
                                    </span>
                                    <span className="font-mono text-[12px] text-[#a1a1a6]">
                                      {activeSection.sync_mode === "auto"
                                        ? "Auto-synced"
                                        : "Manual"}
                                    </span>
                                  </button>
                                ) : (
                                  <div className="flex h-8 w-full items-center justify-between px-2.5 text-[13px] text-[#a1a1a6]">
                                    <span className="inline-flex items-center gap-2.5">
                                      <span
                                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
                                        aria-hidden="true"
                                      >
                                        <span
                                          className={`h-2 w-2 rounded-full ${activeSection.sync_mode === "auto"
                                            ? "bg-[#2dd4bf]"
                                            : "bg-[#71717a]"
                                            }`}
                                        />
                                      </span>
                                      <span>Sync mode</span>
                                    </span>
                                    <span className="font-mono text-[12px] text-[#a1a1a6]">
                                      {activeSection.sync_mode === "auto"
                                        ? "Auto-synced"
                                        : "Manual"}
                                    </span>
                                  </div>
                                )}

                                {editable && (
                                  <button
                                    type="button"
                                    aria-label={`Edit ${activeSection.heading}`}
                                    onClick={() => {
                                      closeOptions();
                                      setEditingSectionId(activeSection.id);
                                      const el = document.getElementById(
                                        `section-${activeSection.id}`,
                                      );
                                      if (
                                        el &&
                                        typeof el.scrollIntoView === "function"
                                      ) {
                                        el.scrollIntoView({
                                          behavior: "smooth",
                                          block: "start",
                                        });
                                      }
                                    }}
                                    className={menuRowBtnClass}
                                  >
                                    <Pencil
                                      className="h-4 w-4 shrink-0 text-[#85858b]"
                                      strokeWidth={1.5}
                                      aria-hidden="true"
                                    />
                                    <span>Edit section</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  aria-label={`History for ${activeSection.heading}`}
                                  onClick={() => {
                                    closeOptions();
                                    setHistorySection(activeSection);
                                  }}
                                  className={menuRowBtnClass}
                                >
                                  <History
                                    className="h-4 w-4 shrink-0 text-[#85858b]"
                                    strokeWidth={1.5}
                                    aria-hidden="true"
                                  />
                                  <span>Revision history</span>
                                </button>

                                {editable &&
                                  project.github_repo_url &&
                                  regenerateButton?.(project, activeSection)}

                                {editable && (
                                  <>
                                    <div className="flex h-8 items-center justify-between px-2.5">
                                      <span className="inline-flex items-center gap-2.5 text-[13px] text-[#a1a1a6]">
                                        <ArrowUpDown
                                          className="h-4 w-4 shrink-0 text-[#85858b]"
                                          strokeWidth={1.5}
                                          aria-hidden="true"
                                        />
                                        <span>Order</span>
                                      </span>
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          aria-label={`Move ${activeSection.heading} up`}
                                          title="Move section up"
                                          disabled={
                                            activeSectionIndex <= 0 ||
                                            reorderMutation.isPending
                                          }
                                          onClick={() =>
                                            reorderMutation.mutate({
                                              first: activeSection,
                                              second:
                                                sortedSections[
                                                activeSectionIndex - 1
                                                ],
                                            })
                                          }
                                          className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] border border-white/[0.08] bg-[#19191b] text-[#a1a1a6] transition-colors duration-[150ms] hover:border-white/[0.18] hover:bg-[#232325] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-35"
                                        >
                                          <ArrowUp
                                            className="h-3.5 w-3.5"
                                            strokeWidth={1.5}
                                            aria-hidden="true"
                                          />
                                        </button>

                                        <button
                                          type="button"
                                          aria-label={`Move ${activeSection.heading} down`}
                                          title="Move section down"
                                          disabled={
                                            activeSectionIndex < 0 ||
                                            activeSectionIndex >=
                                            sortedSections.length - 1 ||
                                            reorderMutation.isPending
                                          }
                                          onClick={() =>
                                            reorderMutation.mutate({
                                              first: activeSection,
                                              second:
                                                sortedSections[
                                                activeSectionIndex + 1
                                                ],
                                            })
                                          }
                                          className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] border border-white/[0.08] bg-[#19191b] text-[#a1a1a6] transition-colors duration-[150ms] hover:border-white/[0.18] hover:bg-[#232325] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-35"
                                        >
                                          <ArrowDown
                                            className="h-3.5 w-3.5"
                                            strokeWidth={1.5}
                                            aria-hidden="true"
                                          />
                                        </button>
                                      </div>
                                    </div>

                                    <button
                                      type="button"
                                      aria-label={`Delete ${activeSection.heading}`}
                                      title="Delete section"
                                      onClick={() => {
                                        closeOptions();
                                        setDeletingSection(activeSection);
                                      }}
                                      className={menuDangerRowClass}
                                    >
                                      <Trash2
                                        className="h-4 w-4 shrink-0"
                                        strokeWidth={1.5}
                                        aria-hidden="true"
                                      />
                                      <span>Delete section</span>
                                    </button>
                                  </>
                                )}
                              </div>
                            </>
                          )}

                          {editable && (
                            <div
                              className={
                                activeSection
                                  ? "border-t border-white/[0.08] p-1"
                                  : "p-1"
                              }
                            >
                              <p className="px-2.5 pb-1 pt-1.5 text-[12px] font-normal text-[#85858b]">
                                Document
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  closeOptions();
                                  setCreateSectionOpen(true);
                                }}
                                className={menuRowBtnClass}
                              >
                                <Plus
                                  className="h-4 w-4 shrink-0 text-[#85858b]"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                                <span>Add section</span>
                              </button>

                              <button
                                type="button"
                                aria-label="Edit document"
                                title="Rename or edit document slug"
                                onClick={() => {
                                  closeOptions();
                                  setEditDocOpen(true);
                                }}
                                className={menuRowBtnClass}
                              >
                                <Pencil
                                  className="h-4 w-4 shrink-0 text-[#85858b]"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                                <span>Rename document</span>
                              </button>

                              <button
                                type="button"
                                aria-label="Delete document"
                                title="Delete document"
                                onClick={() => {
                                  closeOptions();
                                  setDeleteDocOpen(true);
                                }}
                                className={menuDangerRowClass}
                              >
                                <Trash2
                                  className="h-4 w-4 shrink-0"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                                <span>Delete document</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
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
                                ? "border-l-2 border-[var(--doc-heading,#ffffff)] pl-3 -ml-3.5"
                                : ""
                                }`}
                            >
                              <a
                                href={`#section-${sec.id}`}
                                onClick={() => {
                                  scrollLockUntilRef.current = Date.now() + 700;
                                  setSelectedSectionId(sec.id);
                                }}
                                aria-label={`Link to ${sec.heading}`}
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--doc-muted,#8f8f8f)] opacity-60 transition-[color,opacity] hover:opacity-100 hover:text-[var(--doc-heading,#ffffff)] sm:-ml-8"
                              >
                                <Link2
                                  className="h-4 w-4"
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                />
                              </a>
                              <div
                                onClick={() => {
                                  scrollLockUntilRef.current = Date.now() + 700;
                                  setSelectedSectionId(sec.id);
                                }}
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
