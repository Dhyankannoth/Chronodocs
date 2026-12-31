import type { DocumentListItem } from "../../api/types";

export interface DocTreeFolder {
  kind: "folder";
  name: string;
  path: string;
  children: DocTreeNode[];
  docCount: number;
}

export interface DocTreeFile {
  kind: "file";
  name: string;
  path: string;
  doc: DocumentListItem;
  folderPaths: string[];
}

export type DocTreeNode = DocTreeFolder | DocTreeFile;

export interface DocTreeResult {
  nodes: DocTreeNode[];
  orderedDocs: DocumentListItem[];
  folderPathsByDocId: Record<string, string[]>;
  allFolderPaths: string[];
}

const INDEX_NAME_RE = /^(readme|index|overview)$/i;
const collator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

interface MutableFolder {
  name: string;
  path: string;
  folders: Map<string, MutableFolder>;
  files: DocTreeFile[];
}

function splitDocTitle(title: string): string[] {
  const parts = title
    .split(/\s*\/\s*/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [title.trim() || "Untitled"];
}

function compareNodes(a: DocTreeNode, b: DocTreeNode): number {
  const aIsIndex = a.kind === "file" && INDEX_NAME_RE.test(a.name);
  const bIsIndex = b.kind === "file" && INDEX_NAME_RE.test(b.name);

  if (aIsIndex !== bIsIndex) return aIsIndex ? -1 : 1;

  if (a.kind !== b.kind) {
    // Subfolders come before regular files (index files were already promoted above)
    return a.kind === "folder" ? -1 : 1;
  }

  const byName = collator.compare(a.name, b.name);
  if (byName !== 0) return byName;

  if (a.kind === "file" && b.kind === "file") {
    const bySlug = collator.compare(a.doc.slug, b.doc.slug);
    if (bySlug !== 0) return bySlug;
    return collator.compare(a.doc.id, b.doc.id);
  }

  return collator.compare(a.path, b.path);
}

export function buildDocTree(docs: DocumentListItem[]): DocTreeResult {
  const root: MutableFolder = {
    name: "",
    path: "",
    folders: new Map(),
    files: [],
  };

  const folderPathsByDocId: Record<string, string[]> = {};

  for (const doc of docs) {
    const segments = splitDocTitle(doc.title);
    const folderSegments = segments.slice(0, -1);
    const leafName = segments[segments.length - 1];

    let cursor = root;
    const ancestorPaths: string[] = [];

    for (const seg of folderSegments) {
      const key = seg.toLowerCase();
      let nextFolder = cursor.folders.get(key);
      if (!nextFolder) {
        const nextPath = cursor.path ? `${cursor.path}/${key}` : key;
        nextFolder = {
          name: seg,
          path: nextPath,
          folders: new Map(),
          files: [],
        };
        cursor.folders.set(key, nextFolder);
      }
      cursor = nextFolder;
      ancestorPaths.push(cursor.path);
    }

    const filePath = cursor.path
      ? `${cursor.path}/${leafName.toLowerCase()}::${doc.id}`
      : `${leafName.toLowerCase()}::${doc.id}`;

    cursor.files.push({
      kind: "file",
      name: leafName,
      path: filePath,
      doc,
      folderPaths: ancestorPaths,
    });
    folderPathsByDocId[doc.id] = ancestorPaths;
  }

  const orderedDocs: DocumentListItem[] = [];
  const allFolderPaths: string[] = [];

  function finalize(folder: MutableFolder): { nodes: DocTreeNode[]; count: number } {
    const folderNodes: DocTreeFolder[] = [];
    for (const childFolder of folder.folders.values()) {
      allFolderPaths.push(childFolder.path);
      const sub = finalize(childFolder);
      folderNodes.push({
        kind: "folder",
        name: childFolder.name,
        path: childFolder.path,
        children: sub.nodes,
        docCount: sub.count,
      });
    }

    const combined: DocTreeNode[] = [...folderNodes, ...folder.files];
    combined.sort(compareNodes);

    let total = 0;
    for (const node of combined) {
      total += node.kind === "folder" ? node.docCount : 1;
    }
    return { nodes: combined, count: total };
  }

  const { nodes } = finalize(root);

  function collectOrderedDocs(items: DocTreeNode[]) {
    for (const node of items) {
      if (node.kind === "file") {
        orderedDocs.push(node.doc);
      } else {
        collectOrderedDocs(node.children);
      }
    }
  }
  collectOrderedDocs(nodes);

  return {
    nodes,
    orderedDocs,
    folderPathsByDocId,
    allFolderPaths,
  };
}

