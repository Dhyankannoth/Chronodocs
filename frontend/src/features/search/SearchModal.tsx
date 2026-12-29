import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { FileText, Loader2, Search } from "lucide-react";
import { searchProject } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import type { SearchHitOut, SyncMode } from "../../api/types";
import { AlertBanner, DS_INPUT, Modal, SyncModeDot } from "../../components/ui";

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
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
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
            className={`h-10 ${DS_INPUT} pl-9 pr-3`}
          />
        </div>

        <div
          className="inline-flex items-center rounded-ui-sm border border-hairline bg-layer-1 p-0.5"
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
                className={`rounded-[3px] px-2.5 py-1 text-xs font-medium transition-colors duration-[140ms] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan ${
                  active
                    ? "border border-hairline bg-layer-4 text-ink-display"
                    : "border border-transparent text-ink-muted hover:text-ink-body"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="min-h-[160px]">
          {!hasTyped ? (
            <div className="flex flex-col items-center justify-center rounded-ui-md border border-dashed border-hairline-strong bg-layer-1 px-4 py-10 text-center">
              <Search
                className="mb-2 h-5 w-5 text-ink-muted"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="text-[13px] text-ink-secondary">
                Type a keyword or phrase to search documentation sections.
              </p>
            </div>
          ) : searchQuery.isError ? (
            <AlertBanner tone="error" title="Search unavailable">
              {searchQuery.error.message}
            </AlertBanner>
          ) : isWaitingDebounce || searchQuery.isFetching ? (
            <div
              className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-muted"
              role="status"
            >
              <Loader2
                className="h-4 w-4 animate-spin text-accent-teal-solid"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span>Searching</span>
            </div>
          ) : hits.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-ui-md border border-dashed border-hairline-strong bg-layer-1 px-4 py-10 text-center">
              <FileText
                className="mb-2 h-5 w-5 text-ink-muted"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <p className="text-[13px] font-medium text-ink-display">
                No matching sections
              </p>
              <p className="mt-1 text-xs text-ink-secondary">
                Try a different search term or adjust the sync mode filter.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-hairline-subtle overflow-hidden rounded-ui-md border border-hairline bg-layer-1">
              {hits.map((hit) => (
                <li key={hit.section_id}>
                  <button
                    type="button"
                    onClick={() => handleSelectHit(hit)}
                    className="group flex w-full flex-col gap-1.5 px-3.5 py-3 text-left transition-colors duration-[140ms] hover:bg-layer-3 focus-visible:bg-layer-3 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-[-1px]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-xs text-ink-muted">
                          {hit.document_title}
                        </p>
                        <p className="truncate text-sm font-medium text-ink-link group-hover:underline">
                          {hit.section_heading}
                        </p>
                      </div>
                      <span
                        className="shrink-0 rounded-ui-sm border border-hairline bg-layer-4 px-1.5 py-0.5 font-mono text-xs font-medium text-ink-body tabular-nums"
                        title="Relevance score"
                      >
                        {hit.score.toFixed(2)}
                      </span>
                    </div>

                    <p className="line-clamp-2 text-xs leading-relaxed text-ink-secondary">
                      {buildSnippet(hit.content)}
                    </p>

                    <div className="flex items-center gap-3 pt-0.5">
                      <SyncModeDot mode={hit.sync_mode} />
                      <span className="font-mono text-xs text-ink-muted tabular-nums">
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
