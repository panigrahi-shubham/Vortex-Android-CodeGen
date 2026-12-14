// Types for the parts of locators.js used from TypeScript.
export function isDynamic(s: string): boolean;
export function q(s: string): string;
export function annotate(nodes: unknown[], pkg: string): unknown;
export function makeContext(nodes: any[], pkg: string): { matches(text: string): number[] };
