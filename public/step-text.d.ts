import type { UiStep } from '../src/model/recording.ts';
export function stepText(step: UiStep): { verb: string; target: string; tail: string; tone: string };
export function stepSentence(step: UiStep): string;
export function canBeOptional(step: UiStep): boolean;
export function controlKind(type?: string): string;
export function plainTitle(title: string): string;
