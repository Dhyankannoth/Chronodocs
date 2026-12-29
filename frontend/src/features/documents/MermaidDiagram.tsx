import { useEffect, useId, useRef, useState } from "react";

const MAX_CACHE_ENTRIES = 100;

let mermaidPromise: Promise<typeof import("mermaid").default> | null = null;
let renderQueue: Promise<void> = Promise.resolve();
const svgCache = new Map<string, string>();

async function getMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      const mermaid = mod.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "base",
        fontFamily: '"Untitled", Arial, sans-serif',
        imageLabels: false,
        themeVariables: {
          fontSize: "13px",
          primaryColor: "#1c1c1f",
          primaryBorderColor: "#4a4a4b",
          primaryTextColor: "#e4e4e7",
          lineColor: "#9c9ca6",
          secondaryColor: "#141414",
          secondaryBorderColor: "#2dd4bf",
          secondaryTextColor: "#99f6e4",
          tertiaryColor: "#111112",
          tertiaryBorderColor: "#2f2f30",
          tertiaryTextColor: "#b8b8c2",
          background: "#111112",
          mainBkg: "#1c1c1f",
          nodeBorder: "#4a4a4b",
          clusterBkg: "#111112",
          clusterBorder: "#2f2f30",
          edgeLabelBackground: "#090909",
        },
      });
      return mermaid;
    });
  }
  return mermaidPromise;
}

function cacheSvg(source: string, svg: string) {
  if (svgCache.has(source)) {
    svgCache.delete(source);
  } else if (svgCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = svgCache.keys().next().value;
    if (oldestKey !== undefined) {
      svgCache.delete(oldestKey);
    }
  }
  svgCache.set(source, svg);
}

function renderMermaidSvg(id: string, source: string): Promise<string> {
  const cached = svgCache.get(source);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }

  const task = renderQueue.then(async () => {
    const cachedInside = svgCache.get(source);
    if (cachedInside !== undefined) {
      return cachedInside;
    }
    const mermaid = await getMermaid();
    try {
      const { svg } = await mermaid.render(id, source);
      cacheSvg(source, svg);
      return svg;
    } finally {
      if (typeof document !== "undefined") {
        document.getElementById(`d${id}`)?.remove();
      }
    }
  });

  renderQueue = task.then(
    () => undefined,
    () => undefined,
  );

  return task;
}

export function resetMermaidForTests(): void {
  svgCache.clear();
  mermaidPromise = null;
  renderQueue = Promise.resolve();
}

export interface MermaidDiagramProps {
  code: string;
}

export function MermaidDiagram({ code }: MermaidDiagramProps) {
  const trimmed = code.trim();
  const reactId = useId();
  const renderSeqRef = useRef(0);

  const [svg, setSvg] = useState<string | null>(() =>
    trimmed ? (svgCache.get(trimmed) ?? null) : null,
  );
  const [error, setError] = useState<string | null>(() =>
    trimmed ? null : "Mermaid diagram block is empty.",
  );
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    if (!trimmed) {
      setSvg(null);
      setError("Mermaid diagram block is empty.");
      return;
    }

    const cached = svgCache.get(trimmed);
    if (cached !== undefined) {
      setSvg(cached);
      setError(null);
      return;
    }

    let cancelled = false;
    setSvg(null);
    setError(null);

    const safeReactId = reactId.replace(/[^a-zA-Z0-9_-]/g, "");
    renderSeqRef.current += 1;
    const renderId = `mermaid-${safeReactId}-${renderSeqRef.current}`;

    renderMermaidSvg(renderId, trimmed)
      .then((renderedSvg) => {
        if (!cancelled) {
          setSvg(renderedSvg);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const message =
            err instanceof Error
              ? err.message
              : "Could not render Mermaid diagram.";
          setError(message);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [trimmed, reactId]);

  return (
    <figure
      data-mermaid-diagram="true"
      className="my-3 overflow-hidden rounded-ui-md border border-hairline-subtle bg-layer-3"
    >
      <div className="flex items-center justify-between gap-2 border-b border-hairline-subtle bg-layer-1 px-3 py-1.5">
        <span
          className={`text-xs font-medium ${error ? "text-status-danger-fg" : "text-ink-muted"}`}
        >
          {error ? "Diagram syntax error" : "Mermaid diagram"}
        </span>
        {svg && !error && (
          <button
            type="button"
            onClick={() => setShowSource((prev) => !prev)}
            className="rounded-ui-sm border border-hairline bg-layer-4 px-2 py-0.5 text-xs font-medium text-ink-body transition-colors duration-[140ms] hover:border-hairline-strong hover:text-ink-display focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
          >
            {showSource ? "Diagram" : "Source"}
          </button>
        )}
      </div>

      {error ? (
        <>
          <p
            role="alert"
            className="border-b border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs text-status-danger-fg"
          >
            {error}
          </p>
          <pre className="mermaid-source">
            <code>{trimmed}</code>
          </pre>
        </>
      ) : !svg ? (
        <div
          role="status"
          className="px-4 py-6 text-center text-xs text-ink-muted"
        >
          Rendering diagram…
        </div>
      ) : showSource ? (
        <pre className="mermaid-source">
          <code>{trimmed}</code>
        </pre>
      ) : (
        <div
          className="mermaid-diagram overflow-x-auto bg-layer-2 p-4"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
    </figure>
  );
}
