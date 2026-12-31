import type { NetworkRule } from '../src/model/recording.ts';
export const NETWORK_ANSWERS: string[];
export const MAX_BODY: number;
export function checkNetwork(args: unknown): NetworkRule;
export function matchesAddress(address: string, url: string): boolean;
export function isJson(text: string): boolean;
export function contentTypeOf(body: string): 'application/json' | 'text/plain';
export function answerText(args?: Partial<NetworkRule>): string;
export function addressText(args?: Partial<NetworkRule>): string;
