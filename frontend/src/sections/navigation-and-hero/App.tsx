import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";
import { Link as RouterLink, useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { ChronodocMark } from "../../components/ChronodocMark";
import repoPreview from "./assets/chronodoc-repo.svg";
import workspacePreview from "./assets/chronodoc-workspace.svg";
import "./style.css";

const REPO_URL = "https://github.com/Dhyankannoth/Chronodocs";
const CLI_COMMAND = "docker compose up --build";

type NavItem = readonly [label: string, href: string];
type MenuGroup = readonly [eyebrow: string, ...items: NavItem[]];

interface MenuDef {
  name: string;
  path?: string;
  desc: string;
  cta?: NavItem;
  dropdownHeight: number;
  groups: MenuGroup[];
  feature: {
    eyebrow: string;
    heading: string;
    links: NavItem[];
  };
}

const MENUS: MenuDef[] = [
  {
    name: "Product",
    path: "/projects",
    desc: "Generate documentation from code and keep every section reviewable.",
    cta: ["Open Workspace", "/projects"],
    dropdownHeight: 298,
    groups: [
      [
        "Core Features",
        ["GitHub Doc Generation", "/projects"],
        ["Webhook Diff Sync", "/projects"],
        ["Markdown Import", "/projects"],
        ["Hybrid RAG Search", "/projects"],
      ],
      [
        "Editorial Controls",
        ["Auto & Manual Sync Modes", "/projects"],
        ["Revision History", "/projects"],
        ["409 Conflict Guard", "/projects"],
        ["Sanitized Live Preview", "/projects"],
      ],
    ],
    feature: {
      eyebrow: "Built for Real Repos",
      heading: "Keep technical documentation accurate without overwriting manual edits.",
      links: [
        ["Explore Projects", "/projects"],
        ["Start with GitHub", "/login"],
      ],
    },
  },
  {
    name: "Workflow",
    desc: "Move from push event to approved diff with full version traceability.",
    dropdownHeight: 298,
    groups: [
      [
        "Sync Lifecycle",
        ["Inspect Repository", "/projects"],
        ["Background Jobs", "/projects"],
        ["Pending Updates Queue", "/projects"],
        ["Unified Diff Review", "/projects"],
      ],
      [
        "Usage & Limits",
        ["Token Usage Dashboard", "/usage"],
        ["Per-File Receipts", "/usage"],
        ["2 Active Projects Cap", "/projects"],
        ["2 Deletions / Month", "/projects"],
      ],
    ],
    feature: {
      eyebrow: "Safe Automation",
      heading: "Every push to main creates a reviewable draft instead of a silent rewrite.",
      links: [
        ["View Usage Dashboard", "/usage"],
        ["Sign in to start", "/login"],
      ],
    },
  },
  {
    name: "Developers",
    path: "/usage",
    desc: "Contract-first API, Postgres hybrid search, and idempotent webhooks.",
    dropdownHeight: 348,
    groups: [
      [
        "Architecture",
        ["FastAPI + React 19", REPO_URL],
        ["Postgres 18 + pgvector", REPO_URL],
        ["FTS + HNSW Hybrid Retrieval", REPO_URL],
        ["Atomic Token Ledger", "/usage"],
        ["OpenAPI Typed Client", REPO_URL],
      ],
      [
        "Repository",
        ["Source on GitHub", REPO_URL],
        ["Setup & Docker Compose", REPO_URL],
        ["ADRs & Design Notes", REPO_URL],
      ],
    ],
    feature: {
      eyebrow: "Open Source Stack",
      heading: "Inspect the schema, migrations, webhook verifier, and Playwright E2E suite.",
      links: [
        ["Browse on GitHub", REPO_URL],
        ["Open Workspace", "/projects"],
      ],
    },
  },
  {
    name: "Security",
    desc: "Backend-enforced roles, encrypted OAuth tokens, and strict XSS defense.",
    dropdownHeight: 312,
    groups: [
      [
        "Access Control",
        ["Owner / Editor / Viewer RBAC", "/projects"],
        ["Opaque Session Tokens", "/login"],
        ["OAuth PKCE & Linking", "/settings"],
        ["Ownership Transfer", "/projects"],
      ],
      [
        "Protections",
        ["HMAC-SHA256 Webhooks", "/projects"],
        ["Idempotent Delivery IDs", "/projects"],
        ["Sanitized Markdown Rendering", "/projects"],
        ["One-Time Webhook Secrets", "/projects"],
      ],
    ],
    feature: {
      eyebrow: "Defense in Depth",
      heading: "Every role check runs server-side and rendered Markdown is sanitized by default.",
      links: [
        ["Account Settings", "/settings"],
        ["Read Security Design", REPO_URL],
      ],
    },
  },
];

interface SearchItem {
  category: string;
  title: string;
  path: string;
}

const SEARCH_ITEMS: SearchItem[] = [
  { category: "Projects", title: "Active projects & 2-project quota", path: "/projects" },
  { category: "Onboarding", title: "GitHub repository inspection & import", path: "/projects" },
  { category: "Generation", title: "Async full-repo doc generation (202 Jobs)", path: "/projects" },
  { category: "Sync", title: "Pending updates & unified diff review", path: "/projects" },
  { category: "Sync", title: "Selective auto & manual section sync modes", path: "/projects" },
  { category: "Versioning", title: "Revision history & rollback", path: "/projects" },
  { category: "Versioning", title: "409 conflict guard & force approve", path: "/projects" },
  { category: "Search", title: "Hybrid FTS + pgvector RAG search", path: "/projects" },
  { category: "Usage", title: "Token usage dashboard & budget bar", path: "/usage" },
  { category: "Usage", title: "Expandable per-file token receipts", path: "/usage" },
  { category: "Auth", title: "GitHub & Google OAuth PKCE sign-in", path: "/login" },
  { category: "Auth", title: "Explicit provider linking & session settings", path: "/settings" },
  { category: "Security", title: "Owner, Editor & Viewer backend RBAC", path: "/projects" },
  { category: "Webhooks", title: "HMAC-SHA256 secrets & main branch sync", path: "/projects" },
  { category: "Documents", title: "Sanitized Markdown import & live preview", path: "/projects" },
  { category: "Settings", title: "Account profile & token balance", path: "/settings" },
];

function Arrow() {
  return (
    <svg viewBox="0 0 13 13" aria-hidden="true">
      <path d="M1 12 12.5.5M1 .5h11.5V12" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="8.9" cy="8.9" r="7.3" />
      <path d="m14.2 14.2 4.3 4.3" />
    </svg>
  );
}

function NavLinkItem({
  item,
  arrow = false,
  onNavigate,
  ...props
}: {
  item: NavItem;
  arrow?: boolean;
  onNavigate?: () => void;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const isExternal = item[1].startsWith("http");
  if (isExternal) {
    return (
      <a
        href={item[1]}
        target="_blank"
        rel="noreferrer"
        onClick={onNavigate}
        {...props}
      >
        {item[0]}
        <Arrow />
      </a>
    );
  }
  return (
    <RouterLink to={item[1]} onClick={onNavigate} {...props}>
      {item[0]}
      {arrow && <Arrow />}
    </RouterLink>
  );
}

function Action({
  command,
  children,
  onClick,
}: {
  command?: boolean;
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className={`action ${command ? "command" : ""}`}
      onClick={onClick}
    >
      {[false, true].map((hover) => (
        <span
          key={String(hover)}
          aria-hidden={hover || undefined}
          className={`action-face ${hover ? "hover-face" : ""}`}
        >
          <span>
            {command && "$ "}
            {children}
          </span>
          {command ? (
            <svg viewBox="0 0 13 13" aria-hidden="true">
              <path d="M.5 4.5h8v8h-8zM4.5 3V.5h8v8H10" />
            </svg>
          ) : (
            <Arrow />
          )}
        </span>
      ))}
    </button>
  );
}

export default function App() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [active, setActive] = useState(-1);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [copied, setCopied] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [lineStyle, setLineStyle] = useState({ left: 0, width: 0 });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchButtonRef = useRef<HTMLButtonElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const tabRefs = useRef<(HTMLDivElement | null)[]>([]);

  const results = query.trim()
    ? SEARCH_ITEMS.filter((item) =>
        `${item.category} ${item.title}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      ).slice(0, 5)
    : [];

  function closeSearch() {
    setSearch(false);
    setQuery("");
    searchButtonRef.current?.focus();
  }

  function closeMenus() {
    setActive(-1);
    setMobile(false);
  }

  useLayoutEffect(() => {
    const updateLine = () => {
      if (active < 0) return;
      const el = tabRefs.current[active];
      if (!el) return;
      setLineStyle({ left: el.offsetLeft, width: el.offsetWidth });
    };
    updateLine();
    window.addEventListener("resize", updateLine);
    return () => window.removeEventListener("resize", updateLine);
  }, [active]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch((prev) => !prev);
        setActive(-1);
      }
      if (e.key === "Escape") {
        setSearch(false);
        setActive(-1);
        setMobile(false);
        setQuery("");
        searchButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (search) inputRef.current?.focus();
  }, [search]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(CLI_COMMAND);
    } catch {
      const field = document.createElement("textarea");
      field.value = CLI_COMMAND;
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.appendChild(field);
      field.select();
      try {
        document.execCommand("copy");
      } catch {
        // Ignore clipboard fallback failures in locked-down contexts.
      }
      field.remove();
    }
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => setCopied(false), 2000);
  }

  const activeMenu = active >= 0 ? MENUS[active] : null;
  const primaryHref = user ? "/projects" : "/login";
  const secondaryLabel = user ? "Open Workspace" : "Start with GitHub";

  return (
    <div id="reconstruction">
      <div className="ambient">
        <video
          src="https://assets.21st.dev/42nd/studio/e7a55714bccaf7e89812e8793442a0b795a2a041a01051a4490ef5392799b56d/assets/glass.mp4"
          autoPlay
          muted
          loop
          playsInline
        />
        <div className="crt" />
      </div>

      <div
        className={`nav-shade ${active >= 0 || mobile ? "visible" : ""}`}
        onMouseEnter={() => setActive(-1)}
        onClick={closeMenus}
      />

      <header
        onMouseLeave={() => setActive(-1)}
        className={active >= 0 ? "nav-open" : ""}
      >
        <div className="nav-bar">
          <RouterLink className="brand" to="/" aria-label="Chronodoc Home">
            <ChronodocMark />
            <span>Chronodoc</span>
          </RouterLink>

          <nav aria-label="Main navigation">
            {MENUS.map((menu, i) => (
              <div
                key={menu.name}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                className="nav-tab"
                onMouseEnter={() => setActive(i)}
              >
                <button
                  type="button"
                  aria-expanded={active === i}
                  onFocus={() => setActive(i)}
                  onClick={() => setActive(active === i ? -1 : i)}
                >
                  {menu.path ? (
                    <RouterLink to={menu.path}>{menu.name}</RouterLink>
                  ) : (
                    menu.name
                  )}
                </button>
              </div>
            ))}
            <RouterLink onMouseEnter={() => setActive(-1)} to="/projects">
              Workspace
            </RouterLink>
            <span
              className="nav-line"
              style={{
                opacity: active >= 0 ? 1 : 0,
                left: lineStyle.left,
                width: lineStyle.width,
              }}
            />
          </nav>

          <div className="nav-right">
            <a
              className="github"
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
            >
              <img
                src="https://assets.21st.dev/42nd/studio/e7a55714bccaf7e89812e8793442a0b795a2a041a01051a4490ef5392799b56d/assets/github.svg"
                alt="GitHub"
              />
              GitHub
            </a>
            {user ? (
              <>
                <RouterLink className="login" to="/usage">
                  Usage
                </RouterLink>
                <RouterLink className="get-started" to="/projects">
                  Open App
                </RouterLink>
              </>
            ) : (
              <>
                <RouterLink className="login" to="/login">
                  Login
                </RouterLink>
                <RouterLink className="get-started" to="/login">
                  Get Started
                </RouterLink>
              </>
            )}
            <button
              type="button"
              className="search-toggle"
              aria-label="Search (Command+K)"
              ref={searchButtonRef}
              onClick={() => {
                setSearch(true);
                setActive(-1);
              }}
            >
              <SearchIcon />
            </button>
            <button
              type="button"
              className="mobile-toggle"
              aria-label={mobile ? "Close menu" : "Open menu"}
              onClick={() => setMobile((prev) => !prev)}
            >
              {mobile ? "×" : "☰"}
            </button>
          </div>
        </div>

        <div
          className="dropdown-background"
          style={{ height: activeMenu ? activeMenu.dropdownHeight : 0 }}
        />

        {MENUS.map((menu, i) => (
          <div
            key={menu.name}
            className={`dropdown ${active === i ? "open" : ""}`}
            aria-hidden={active !== i}
            inert={active !== i}
          >
            <div className="menu-description">
              {menu.desc}
              {menu.cta && (
                <div className="description-link">
                  <NavLinkItem item={menu.cta} arrow onNavigate={closeMenus} />
                </div>
              )}
            </div>

            {menu.groups.map(([eyebrow, ...items]) => (
              <div className="menu-group" key={eyebrow}>
                <div className="eyebrow">{eyebrow}</div>
                {items.map((item) => (
                  <NavLinkItem
                    item={item}
                    key={item[0]}
                    onNavigate={closeMenus}
                  />
                ))}
              </div>
            ))}

            <div className="menu-feature">
              <div className="eyebrow">{menu.feature.eyebrow}</div>
              <h4>{menu.feature.heading}</h4>
              <div className="feature-links">
                {menu.feature.links.map((item) => (
                  <NavLinkItem
                    item={item}
                    key={item[0]}
                    arrow
                    onNavigate={closeMenus}
                  />
                ))}
              </div>
            </div>
          </div>
        ))}

        {mobile && (
          <div className="mobile-menu">
            {MENUS.map((menu, i) => (
              <div key={menu.name}>
                <button
                  type="button"
                  onClick={() => setActive(active === i ? -1 : i)}
                >
                  {menu.name}
                  <span>{active === i ? "−" : "+"}</span>
                </button>
                {active === i && (
                  <div>
                    {menu.groups.flatMap(([, ...items]) => items).map((item) => (
                      <NavLinkItem
                        key={item[0]}
                        item={item}
                        onNavigate={closeMenus}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))}
            <NavLinkItem item={["Workspace", "/projects"]} onNavigate={closeMenus} />
            {user ? (
              <>
                <NavLinkItem item={["Usage", "/usage"]} onNavigate={closeMenus} />
                <NavLinkItem item={["Open App", "/projects"]} onNavigate={closeMenus} />
              </>
            ) : (
              <>
                <NavLinkItem item={["Login", "/login"]} onNavigate={closeMenus} />
                <NavLinkItem item={["Get Started", "/login"]} onNavigate={closeMenus} />
              </>
            )}
          </div>
        )}
      </header>

      <main className="hero">
        <div className="grid-lines">
          {[0, 1, 2, 3, 4].map((n) => (
            <i key={n} />
          ))}
        </div>

        <div className="hero-layout">
          <div className="hero-content">
            <div className="hero-text">
              <h1>Living Docs Synced to Your Code</h1>
              <p>
                Generate versioned docs from any GitHub repo and keep every
                section in sync with main through reviewable diffs.
              </p>
            </div>

            <div className="actions">
              <Action command onClick={copyCommand}>
                {copied ? "Copied!" : CLI_COMMAND}
              </Action>
              <RouterLink className="demo-link" to={primaryHref}>
                <span className="action">
                  {[false, true].map((hover) => (
                    <span
                      key={String(hover)}
                      className={`action-face ${hover ? "hover-face" : ""}`}
                      aria-hidden={hover || undefined}
                    >
                      <span>{secondaryLabel}</span>
                      <Arrow />
                    </span>
                  ))}
                </span>
              </RouterLink>
            </div>
          </div>

          <div className="media-stack">
            <div className="media-panel media-one">
              <img
                src={workspacePreview}
                alt="Chronodoc documentation workspace and reviewable diff preview"
              />
            </div>
            <div className="media-panel media-two">
              <img
                src={repoPreview}
                alt="GitHub repository and webhook diff sync configuration"
              />
            </div>
          </div>
        </div>
      </main>

      {search && (
        <div
          className="search-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeSearch();
          }}
        >
          <div
            className="search-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Search Chronodoc"
            onKeyDown={(e) => {
              if (e.key === "Tab") {
                const nodes = Array.from(
                  e.currentTarget.querySelectorAll<HTMLElement>(
                    "input,button,a",
                  ),
                );
                const first = nodes[0];
                const last = nodes[nodes.length - 1];
                if (first && last) {
                  if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                  } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                  }
                }
              }
            }}
          >
            <div className="search-field">
              <SearchIcon />
              <input
                ref={inputRef}
                placeholder="Search Chronodoc"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelected(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && results.length > 0) {
                    e.preventDefault();
                    setSelected((s) => (s + 1) % results.length);
                  }
                  if (e.key === "ArrowUp" && results.length > 0) {
                    e.preventDefault();
                    setSelected((s) => (s - 1 + results.length) % results.length);
                  }
                  if (e.key === "Enter" && results[selected]) {
                    const target = results[selected].path;
                    setSearch(false);
                    setQuery("");
                    navigate(target);
                  }
                }}
              />
              <button type="button" onClick={closeSearch} aria-label="Cancel">
                ESC
              </button>
            </div>

            {!query ? (
              <div className="empty-search">No recent searches</div>
            ) : results.length ? (
              <div className="search-results">
                {results.map((result, i) => (
                  <RouterLink
                    key={result.title}
                    className={i === selected ? "selected" : ""}
                    to={result.path}
                    onMouseEnter={() => setSelected(i)}
                    onClick={() => {
                      setSearch(false);
                      setQuery("");
                    }}
                  >
                    <svg className="hash" viewBox="0 0 20 20" aria-hidden="true">
                      <path d="M7 1v18M13 1v18M1 7h18M1 13h18" />
                    </svg>
                    <span>
                      <span className="result-title">{result.category}</span>
                      <small>{result.title}</small>
                    </span>
                    {i === selected && <span className="return">↵</span>}
                  </RouterLink>
                ))}
              </div>
            ) : (
              <div className="no-results">
                No results for <strong>“{query}”</strong>
                <p>Try searching for:</p>
                <button type="button" onClick={() => setQuery("sync")}>
                  Sync
                </button>
              </div>
            )}

            <footer className="search-footer">
              <span>
                <kbd>↵</kbd> to select
              </span>
              <span>
                <kbd>↓</kbd> <kbd>↑</kbd> to navigate
              </span>
              <span>
                <kbd>esc</kbd> to close
              </span>
              <span className="search-powered">Chronodoc Hybrid Search</span>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
