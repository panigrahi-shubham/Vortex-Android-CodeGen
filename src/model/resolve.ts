// Finds the controls that a stored locator matches on a captured screen, the way MobileWright matches them.
import type { TreeNode } from '../tree.js';
import type { LocatorParts } from './recording.ts';

/** Mobilewright's exact matching, for the locators Vortex writes. */
export function matching(nodes: TreeNode[], by: string, value: string): TreeNode[] {
  if (by === 'id') return nodes.filter((n) => n.identifier === value || n.identifier.endsWith(`:id/${value}`));
  if (by === 'label') return nodes.filter((n) => n.label === value);
  if (by === 'text') return nodes.filter((n) => (n.text || n.label) === value);
  return nodes.filter((n) => n.type.toLowerCase() === value.toLowerCase());
}

function inside(nodes: TreeNode[], row: TreeNode): TreeNode[] {
  return row.childIds.flatMap((id) => nodes.filter((n) => n.id === id)).flatMap((n) => [n, ...inside(nodes, n)]);
}

/** Every control that a stored locator matches on this screen. */
export function resolveParts(nodes: TreeNode[], parts: LocatorParts): TreeNode[] {
  if (parts.by !== 'scoped') return matching(nodes, parts.by, parts.value ?? '');
  const rows = matching(nodes, 'id', parts.container ?? '').filter((row) => matching(inside(nodes, row), 'text', parts.anchorText ?? '').length);
  return parts.inner ? rows.flatMap((row) => matching(inside(nodes, row), parts.inner!.by, parts.inner!.value)) : rows;
}
