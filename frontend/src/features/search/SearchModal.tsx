import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { FileText, Loader2, Search } from "lucide-react";
import { searchProject } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { SearchHitOut, SyncMode } from "../../api/types";
import { AlertBanner, Modal, SyncModeDot } from "../../components/ui";

type SyncFilter = "all" | SyncMode;

const SYNC_FILTERS: { value: SyncFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "auto", label: "Auto" },
  { value: "manual", label: "Manual" },
];

function buildSnippet(content: string, maxLength = 160): string {
  const plain = content.replace(/[`*_#>\[\]]/g, "").replace(/\s+/g, " ").trim();
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, maxLength).trimEnd()}...`;
}

export function SearchModal({
  projectId,
  open,
  onClose,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [syncFilter, setSyncFilter] = useState<SyncFilter>("all");

  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 0);
      return () => window.clearTimeout(id);
    }
    setQuery("");
    setDebouncedQuery("");
    setSyncFilter("all");
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const syncModeParam: SyncMode | null =
    syncFilter === "all" ? null : syncFilter;

  const searchQuery = useQuery({
    queryKey: queryKeys.search(projectId, debouncedQuery, syncModeParam),
    queryFn: () =>
      searchProject(projectId, {
        q: debouncedQuery,
        limit: 10,
        sync_mode: syncModeParam,
      }),
    enabled: open && debouncedQuery.length > 0,
  });

  function handleSelectHit(hit: SearchHitOut) {
    onClose();
    navigate(
      `/projects/${projectId}/docs/${hit.document_id}#section-${hit.section_id}`,
    );
  }

  const hits = searchQuery.data ?? [];
  const hasTyped = query.trim().length > 0;
  const isWaitingDebounce = hasTyped && query.trim() !== debouncedQuery;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Search documentation"
      description="Find sections across this project by keyword or topic."
      maxWidth="max-w-xl"
    >
      <div className="space-y-4">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sections..."
            aria-label="Search documentation"
            className="h-10 w-full rounded-lg border border-stone-200 bg-white pl-9 pr-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
          />
        </div>

        <div
          className="inline-flex items-center rounded-lg border border-stone-200 bg-stone-50 p-0.5"
          role="group"
          aria-label="Filter by sync mode"
        >
          {SYNC_FILTERS.map((item) => {
            const active = syncFilter === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                onClick={() => setSyncFilter(item.value)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 ${
                  active
                    ? "bg-white text-zinc-900 border border-stone-200"
                    : "text-zinc-600 border border-transparent hover:text-zinc-900"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="min-h-[160px]">
          {!hasTyped ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-stone-200 bg-stone-50/50 px-4 py-10 text-center">
              <Search
                className="mb-2 h-5 w-5 text-zinc-400"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="text-sm text-zinc-600">
                Type a keyword or phrase to search documentation sections.
              </p>
            </div>
          ) : searchQuery.isError ? (
            <AlertBanner tone="error" title="Search unavailable">
              {searchQuery.error.message}
            </AlertBanner>
          ) : isWaitingDebounce || searchQuery.isFetching ? (
            <div
              className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-500"
              role="status"
            >
              <Loader2
                className="h-4 w-4 animate-spin text-zinc-400"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Searching</span>
            </div>
          ) : hits.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-stone-200 bg-stone-50/50 px-4 py-10 text-center">
              <FileText
                className="mb-2 h-5 w-5 text-zinc-400"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-zinc-900">
                No matching sections
              </p>
              <p className="mt-1 text-xs text-zinc-600">
                Try a different search term or adjust the sync mode filter.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-stone-200 overflow-hidden rounded-lg border border-stone-200 bg-white">
              {hits.map((hit) => (
                <li key={hit.section_id}>
                  <button
                    type="button"
                    onClick={() => handleSelectHit(hit)}
                    className="flex w-full flex-col gap-1.5 px-3.5 py-3 text-left transition-colors hover:bg-stone-50 focus-visible:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-700"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-xs text-zinc-500">
                          {hit.document_title}
                        </p>
                        <p className="truncate text-sm font-semibold text-zinc-900">
                          {hit.section_heading}
                        </p>
                      </div>
                      <span
                        className="shrink-0 rounded-md border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-xs font-medium text-zinc-700 tabular-nums"
                        title="Relevance score"
                      >
                        {hit.score.toFixed(2)}
                      </span>
                    </div>

                    <p className="line-clamp-2 text-xs leading-relaxed text-zinc-600">
                      {buildSnippet(hit.content)}
                    </p>

                    <div className="flex items-center gap-3 pt-0.5">
                      <SyncModeDot mode={hit.sync_mode} />
                      <span className="text-xs text-zinc-500 tabular-nums">
                        v{hit.version}
                      </span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
