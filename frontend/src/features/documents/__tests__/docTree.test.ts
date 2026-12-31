import { describe, expect, it } from "vitest";
import type { DocumentListItem } from "../../../api/types";
import { buildDocTree, type DocTreeFolder } from "../docTree";

function makeDoc(id: string, title: string, slug = id): DocumentListItem {
  return {
    id,
    title,
    slug,
    created_at: "2026-12-01T00:00:00Z",
  };
}

describe("buildDocTree", () => {
  it("builds recursive nested folders and orders index files, subfolders, and natural numeric files", () => {
    const docs: DocumentListItem[] = [
      makeDoc("d-f10", "Docs / Features / 10 Scale"),
      makeDoc("d-adr5", "Docs / Adr / 0005 Document Editor"),
      makeDoc("d-deep", "docs / adr / Deep / 01 Alpha"),
      makeDoc("d-f2", "Docs / Features / 02 Projects"),
      makeDoc("d-req", "Docs / Requirements"),
      makeDoc("d-adr3", "Docs / Adr / 0003 Database"),
      makeDoc("d-readme", "Docs / Features / README"),
      makeDoc("d-adr4", "Docs / Adr / 0004 Api Design"),
      makeDoc("d-root", "Root Overview"),
    ];

    const result = buildDocTree(docs);

    // Top level: "Docs" folder before regular file "Root Overview"
    expect(result.nodes.map((n) => `${n.kind}:${n.name}`)).toEqual([
      "folder:Docs",
      "file:Root Overview",
    ]);

    const docsFolder = result.nodes[0] as DocTreeFolder;
    expect(docsFolder.docCount).toBe(8);

    // Inside "Docs": subfolders (Adr, Features) before regular file (Requirements)
    expect(docsFolder.children.map((n) => `${n.kind}:${n.name}`)).toEqual([
      "folder:Adr",
      "folder:Features",
      "file:Requirements",
    ]);

    // Case-insensitive folder merging: "docs / adr / Deep / 01 Alpha" merged into "Docs / Adr"
    const adrFolder = docsFolder.children[0] as DocTreeFolder;
    expect(adrFolder.docCount).toBe(4);
    expect(adrFolder.children.map((n) => `${n.kind}:${n.name}`)).toEqual([
      "folder:Deep",
      "file:0003 Database",
      "file:0004 Api Design",
      "file:0005 Document Editor",
    ]);

    // Inside "Features": README promoted first, then natural numeric sort (02 before 10)
    const featuresFolder = docsFolder.children[1] as DocTreeFolder;
    expect(featuresFolder.docCount).toBe(3);
    expect(featuresFolder.children.map((n) => `${n.kind}:${n.name}`)).toEqual([
      "file:README",
      "file:02 Projects",
      "file:10 Scale",
    ]);

    // Ordered depth-first list
    expect(result.orderedDocs.map((d) => d.id)).toEqual([
      "d-deep",
      "d-adr3",
      "d-adr4",
      "d-adr5",
      "d-readme",
      "d-f2",
      "d-f10",
      "d-req",
      "d-root",
    ]);

    // Ancestor folder paths tracked for auto-expansion
    expect(result.folderPathsByDocId["d-deep"]).toEqual([
      "docs",
      "docs/adr",
      "docs/adr/deep",
    ]);
    expect(result.folderPathsByDocId["d-root"]).toEqual([]);
    expect(result.allFolderPaths).toHaveLength(4);
  });
});

