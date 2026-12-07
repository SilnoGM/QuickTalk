import type { PhraseFolder } from '../../shared/types';

export type PhraseFolderNode = PhraseFolder & {
  children: PhraseFolderNode[];
};

export function buildPhraseFolderTree(folders: PhraseFolder[]): PhraseFolderNode[] {
  const nodes = new Map<string, PhraseFolderNode>();
  for (const folder of folders) {
    nodes.set(folder.id, { ...folder, children: [] });
  }
  const roots: PhraseFolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parent_id ? nodes.get(node.parent_id) : undefined;
    if (parent && parent.id !== node.id) parent.children.push(node);
    else roots.push(node);
  }
  const sortNodes = (list: PhraseFolderNode[]) => {
    list.sort((left, right) => left.sort - right.sort || left.name.localeCompare(right.name, 'zh-CN'));
    for (const node of list) sortNodes(node.children);
  };
  sortNodes(roots);
  return roots;
}

export function flattenPhraseFolders(
  tree: PhraseFolderNode[],
  depth = 0
): Array<{ folder: PhraseFolderNode; depth: number }> {
  const result: Array<{ folder: PhraseFolderNode; depth: number }> = [];
  for (const node of tree) {
    result.push({ folder: node, depth });
    result.push(...flattenPhraseFolders(node.children, depth + 1));
  }
  return result;
}

export function phraseFolderAncestors(folders: PhraseFolder[], folderId: string): PhraseFolder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const chain: PhraseFolder[] = [];
  const seen = new Set<string>();
  let current = folderId ? byId.get(folderId) : undefined;
  while (current) {
    if (seen.has(current.id)) break;
    seen.add(current.id);
    chain.unshift(current);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return chain;
}
