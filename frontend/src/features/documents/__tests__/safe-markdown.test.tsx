import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SafeMarkdown } from "../SafeMarkdown";

declare global {
  interface Window {
    __xss?: number;
  }
}

describe("SafeMarkdown", () => {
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
});
