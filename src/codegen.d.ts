import type { UiStep } from './model/recording.ts';
export function generate(steps: UiStep[], options: { name: string; bundleId?: string; size?: { width: number; height: number }; launchValues?: Record<string, string> }): string;
