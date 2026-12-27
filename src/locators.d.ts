// Types for the parts of locators.js used from TypeScript.
import type { LocatorParts } from './model/recording.ts';
export function isDynamic(s: string): boolean;
export function q(s: string): string;
export function idExpr(identifier: string, pkg: string): string;
export function annotate(nodes: unknown[], pkg: string): unknown;
export function makeContext(nodes: any[], pkg: string): { matches(text: string): number[] };
export function bestTarget(node: any, context: unknown): { kind: string; expr: string | null; quality: number; warnings: string[]; parts?: LocatorParts; viaAncestor: boolean };
