import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInitialize, mockRender } = vi.hoisted(() => ({
  mockInitialize: vi.fn(),
  mockRender: vi.fn(),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: mockInitialize,
    render: mockRender,
  },
}));

import { resetMermaidForTests } from "../MermaidDiagram";
import { SafeMarkdown } from "../SafeMarkdown";

declare global {
  interface Window {
    __xss?: number;
  }
}

describe("SafeMarkdown", () => {
  beforeEach(() => {
    resetMermaidForTests();
    mockInitialize.mockReset();
    mockRender.mockReset();
  });

  it("neutralizes script tags, onerror attributes, and javascript URLs", () => {
    delete window.__xss;

    const payload = [
      "Safe paragraph",
      "",
      "<script>window.__xss=1</script>",
      "",
      '<img src=x onerror="window.__xss=1">',
      "",
      "[click](javascript:alert(1))",
    ].join("\n");

    const { container } = render(<SafeMarkdown content={payload} />);

    expect(container.querySelector(".md-prose")).toBeInTheDocument();
    expect(screen.getByText("Safe paragraph")).toBeInTheDocument();

    expect(window.__xss).toBeUndefined();
    expect(container.querySelector("script")).toBeNull();

    const imgs = container.querySelectorAll("img");
    for (const img of imgs) {
      expect(img.hasAttribute("onerror")).toBe(false);
    }

    const links = container.querySelectorAll("a");
    for (const link of links) {
      const href = link.getAttribute("href") ?? "";
      expect(href.toLowerCase().startsWith("javascript:")).toBe(false);
    }
  });

  it("renders standard GFM markdown elements safely", () => {
    const md = [
      "## Overview",
      "",
      "Use `npm test` to run **all** checks.",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| One | Two |",
      "",
      "[Docs](https://chronodoc.dev/docs)",
    ].join("\n");

    render(<SafeMarkdown content={md} />);

    expect(screen.getByRole("heading", { level: 2, name: "Overview" })).toBeInTheDocument();
    expect(screen.getByText("npm test")).toBeInTheDocument();
    expect(screen.getByText("One")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "https://chronodoc.dev/docs",
    );
  });

  it("renders mermaid code fences as diagrams with strict security config and toggles Source/Diagram", async () => {
    const user = userEvent.setup();
    mockRender.mockResolvedValue({
      svg: '<svg data-testid="mock-mermaid-svg"><text>Push</text></svg>',
    });

    const md = ["```mermaid", "flowchart LR", "  A[Push] --> B[Webhook]", "```"].join("\n");
    const { container } = render(<SafeMarkdown content={md} />);

    expect(await screen.findByTestId("mock-mermaid-svg")).toBeInTheDocument();
    expect(mockInitialize).toHaveBeenCalledTimes(1);
    expect(mockInitialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        imageLabels: false,
      }),
    );
    expect(container.querySelector("pre figure")).toBeNull();
    expect(mockRender).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.queryByTestId("mock-mermaid-svg")).not.toBeInTheDocument();
    const sourcePre = container.querySelector("pre.mermaid-source");
    expect(sourcePre).toBeInTheDocument();
    expect(sourcePre).toHaveTextContent("flowchart LR");

    await user.click(screen.getByRole("button", { name: "Diagram" }));
    expect(await screen.findByTestId("mock-mermaid-svg")).toBeInTheDocument();
    expect(mockRender).toHaveBeenCalledTimes(1);
  });

  it("does not invoke mermaid for non-mermaid code fences or inline code", () => {
    const md = [
      "Inline `mermaid` token.",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    const { container } = render(<SafeMarkdown content={md} />);

    const codeBlock = container.querySelector("pre code");
    expect(codeBlock).toBeInTheDocument();
    expect(codeBlock).toHaveTextContent("const x = 1;");
    expect(screen.getByText("mermaid").tagName).toBe("CODE");
    expect(mockRender).not.toHaveBeenCalled();
    expect(mockInitialize).not.toHaveBeenCalled();
  });

  it("falls back cleanly when mermaid fails with a syntax error", async () => {
    mockRender.mockRejectedValue(new Error("Parse error on line 2"));

    const md = ["```mermaid", "flowchart LR", "  A --> ??? [broken", "```"].join("\n");
    const { container } = render(<SafeMarkdown content={md} />);

    expect(await screen.findByText("Diagram syntax error")).toBeInTheDocument();
    expect(screen.getByText(/Parse error on line 2/i)).toBeInTheDocument();
    expect(container.querySelector("pre.mermaid-source")).toHaveTextContent(
      "A --> ??? [broken",
    );
  });

  it("renders fenced code blocks with line numbers while preserving exact code text and XSS safety", () => {
    const md = [
      "```ts",
      "// Initialize config",
      "const msg = '<script>window.__xss=1</script>';",
      "export default msg;",
      "```",
    ].join("\n");

    const { container } = render(<SafeMarkdown content={md} />);

    const wrapper = container.querySelector(".docs-codeblock");
    expect(wrapper).toBeInTheDocument();

    const gutter = wrapper?.querySelector('pre [aria-hidden="true"]');
    expect(gutter).toBeInTheDocument();
    expect(gutter?.textContent).toBe("123");

    const codeEl = container.querySelector("pre code");
    expect(codeEl).toBeInTheDocument();
    expect(codeEl?.textContent).toBe(
      "// Initialize config\nconst msg = '<script>window.__xss=1</script>';\nexport default msg;",
    );
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
  });
});
