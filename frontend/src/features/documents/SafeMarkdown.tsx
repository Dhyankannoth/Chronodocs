import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, Copy } from "lucide-react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { MermaidDiagram } from "./MermaidDiagram";

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

const CODE_KEYWORDS = new Set([
  "import",
  "from",
  "export",
  "default",
  "const",
  "let",
  "var",
  "function",
  "return",
  "async",
  "await",
  "if",
  "else",
  "for",
  "while",
  "of",
  "in",
  "try",
  "catch",
  "throw",
  "new",
  "class",
  "extends",
  "type",
  "interface",
  "def",
  "True",
  "False",
  "None",
  "true",
  "false",
  "null",
  "undefined",
]);

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function extractCodeInfo(
  children: ReactNode,
): { code: string; language: string } | null {
  const items = Children.toArray(children);
  if (items.length !== 1) return null;
  const child = items[0];
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    return null;
  }
  const className = child.props.className ?? "";
  const match = className.match(/\blanguage-([\w+-]+)\b/i);
  return {
    code: extractText(child.props.children).replace(/\n$/, ""),
    language: match ? match[1].toLowerCase() : "",
  };
}

function tokenizeCodeLine(line: string, lineIndex: number): ReactNode[] {
  const nodes: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];

    // Line comments: // ... or # ... (at line start or preceded by whitespace)
    if (
      (ch === "/" && next === "/") ||
      (ch === "#" && (i === 0 || /\s/.test(line[i - 1])))
    ) {
      nodes.push(
        <span key={`${lineIndex}-${key++}`} style={{ color: "#6e7681" }}>
          {line.slice(i)}
        </span>,
      );
      break;
    }

    // Inline block comments: /* ... */
    if (ch === "/" && next === "*") {
      const end = line.indexOf("*/", i + 2);
      const stop = end === -1 ? line.length : end + 2;
      nodes.push(
        <span key={`${lineIndex}-${key++}`} style={{ color: "#6e7681" }}>
          {line.slice(i, stop)}
        </span>,
      );
      i = stop;
      continue;
    }

    // String literals: '...', "...", `...`
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      nodes.push(
        <span key={`${lineIndex}-${key++}`} style={{ color: "#79c0ff" }}>
          {line.slice(i, j)}
        </span>,
      );
      i = j;
      continue;
    }

    // Identifiers, keywords, and function calls
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_$]/.test(line[j])) {
        j += 1;
      }
      const word = line.slice(i, j);
      if (CODE_KEYWORDS.has(word)) {
        nodes.push(
          <span key={`${lineIndex}-${key++}`} style={{ color: "#ff7b72" }}>
            {word}
          </span>,
        );
      } else if (line[j] === "(") {
        nodes.push(
          <span key={`${lineIndex}-${key++}`} style={{ color: "#d2a8ff" }}>
            {word}
          </span>,
        );
      } else {
        nodes.push(word);
      }
      i = j;
      continue;
    }

    // Numeric literals
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[0-9._]/.test(line[j])) {
        j += 1;
      }
      nodes.push(
        <span key={`${lineIndex}-${key++}`} style={{ color: "#ffa657" }}>
          {line.slice(i, j)}
        </span>,
      );
      i = j;
      continue;
    }

    // Plain character run
    let j = i + 1;
    while (j < line.length && !/[A-Za-z0-9_$'"`/#]/.test(line[j])) {
      j += 1;
    }
    nodes.push(line.slice(i, j));
    i = j;
  }

  return nodes;
}

function DocsCodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const lines = code.split("\n");

  async function handleCopy() {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in non-secure contexts
    }
  }

  return (
    <div
      className="docs-codeblock group relative my-6 overflow-hidden rounded-[4px] border border-[var(--doc-code-border,#222222)] bg-[var(--doc-code-bg,#121212)]"
      data-language={language || undefined}
    >
      <button
        type="button"
        onClick={handleCopy}
        aria-label="Copy code"
        className="absolute right-2.5 top-2.5 z-10 inline-flex h-7 w-7 items-center justify-center rounded-[4px] border border-white/[0.12] bg-[#1a1a1a] text-[#a1a1aa] opacity-0 transition-[opacity,color,border-color] duration-[140ms] hover:border-white/[0.28] hover:text-white focus:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white group-hover:opacity-100"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-white" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>

      <pre className="!m-0 !border-0 !bg-transparent !p-0 overflow-x-auto !text-[13.5px] !leading-[1.7]">
        <div className="flex min-w-0 py-5 pr-6">
          <div
            aria-hidden="true"
            className="select-none pl-4 pr-5 text-right font-mono text-[13.5px] leading-[1.7] text-[#525252] tabular-nums"
          >
            {lines.map((_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
          <code className="block min-w-0 flex-1 font-mono text-[13.5px] leading-[1.7] text-[#e5e5e5]">
            {lines.map((line, idx) => (
              <Fragment key={idx}>
                {tokenizeCodeLine(line, idx)}
                {idx < lines.length - 1 ? "\n" : null}
              </Fragment>
            ))}
          </code>
        </div>
      </pre>
    </div>
  );
}

export function SafeMarkdown({ content, className = "" }: SafeMarkdownProps) {
  return (
    <div className={className ? `md-prose ${className}` : "md-prose"}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          pre({ children, ...props }) {
            const info = extractCodeInfo(children);
            if (info) {
              if (info.language === "mermaid") {
                return <MermaidDiagram code={info.code} />;
              }
              return <DocsCodeBlock code={info.code} language={info.language} />;
            }
            return <pre {...props}>{children}</pre>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
