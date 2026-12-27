import type { OutlineNode } from './types.ts';
export interface Selector { by: 'css' | 'xpath'; value: string }
export interface PageElement {
  /** How many elements the recorded locator matches now. The rest is there only when it is 1. */
  matches: number;
  url: string;
  tag?: string;
  name?: string;
  editable?: boolean;
  fieldLabel?: string;
  text?: string;
  attributes?: Record<string, string>;
  around?: { element: OutlineNode; parent: OutlineNode | null; siblings: OutlineNode[] };
}
export function describeElement(recorded: Selector): PageElement;
/** For each selector: how many elements it matches (-1 = not valid), and whether the first one is the recorded element. */
export function tryLocators(recorded: Selector, selectors: Selector[]): { matches: number; url: string; results: { count: number; same: boolean }[] };
