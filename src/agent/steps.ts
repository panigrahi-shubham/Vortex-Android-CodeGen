// Turns steps that the connected AI wrote into recorder steps, so that they go through the same generator, the same
// risk rules and the same checks as a flow that a person recorded.

import type { LocatorParts, UiStep } from '../model/recording.ts';
import type { TreeNode } from '../tree.js';
import { assertDeepLink } from '../device.js';
import { stepConfidence } from './locators.ts';
import { hasMask } from './privacy.ts';
import { AgentError } from './sessions.ts';

type Body = Record<string, unknown>;
export const DO = ['tap', 'long_press', 'type', 'clear', 'scroll_to', 'scroll', 'back', 'enter', 'wait_for', 'wait_until_gone', 'open_link', 'restart_app', 'picture'] as const;
const TYPES = { tap: 'tap', long_press: 'longpress', type: 'type', clear: 'clear', scroll_to: 'scroll_to', wait_for: 'wait_visible', wait_until_gone: 'wait_hidden' } as const;
const bad = (message: string) => new AgentError('BAD_INPUT', message, 400);

/** A locator given by the AI: { by: id|label|text, value, position? } or { by: "row", row_id, row_text, inside? }. */
export function partsFrom(raw: unknown, where: string): LocatorParts {
  const el = (raw ?? {}) as Body;
  const word = (v: unknown, name: string): string => {
    if (typeof v !== 'string' || !v || v.length > 500) throw bad(`${where} needs ${name}.`);
    if (hasMask(v)) throw bad(`${where} uses a value that Vortex has hidden. Use another locator.`);
    return v;
  };
  if (el.by === 'row') {
    const inside = el.inside as Body | undefined;
    if (inside && !['id', 'label', 'text'].includes(String(inside.by))) throw bad(`${where}.inside needs by (id, label or text) and value.`);
    return { by: 'scoped', container: word(el.row_id, 'row_id'), anchorText: word(el.row_text, 'row_text'), inner: inside ? { by: inside.by as 'id', value: word(inside.value, 'inside.value') } : null };
  }
  if (!['id', 'label', 'text'].includes(String(el.by))) throw bad(`${where} needs by (id, label, text or row) and value.`);
  if (el.position !== undefined && (!Number.isInteger(el.position) || Number(el.position) < 0)) throw bad(`${where}.position must be 0 or more.`);
  return { by: el.by as 'id', value: word(el.value, 'value'), ...(el.position !== undefined ? { index: Number(el.position) } : {}) };
}

/** What the AI's session has seen of a control with this id: its words decide whether a tap on it is risky. */
export type SeenIds = Map<string, { type: string; words: string }>;
export function remember(seen: SeenIds, nodes: TreeNode[], app: string): void {
  const words = (n: TreeNode, deep = 0): string[] => [n.text, n.label, ...(deep < 4 ? n.childIds.flatMap((id) => words(nodes[id], deep + 1)) : [])].filter(Boolean);
  for (const n of nodes) if (n.identifier) {
    const known = { type: n.type, words: words(n).join(' ').slice(0, 200) };
    seen.set(n.identifier, known);
    if (n.identifier.startsWith(`${app}:id/`)) seen.set(n.identifier.slice(app.length + 4), known);
  }
}

export function stepsFrom(raw: unknown, o: { seen: SeenIds; size: { width: number; height: number } | null }): UiStep[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw bad('steps must hold 1 to 200 steps.');
  const screen = { name: 'App', activity: null };
  return raw.map((r: Body, i): UiStep => {
    const where = `steps[${i}]`, kind = String(r?.do);
    if (!(DO as readonly string[]).includes(kind)) throw bad(`${where}.do must be one of: ${DO.join(', ')}.`);
    if (kind === 'back' || kind === 'enter') return { type: 'press', title: kind, args: { key: kind.toUpperCase() }, screen };
    if (kind === 'restart_app') throw bad(`${where}: every test already starts the app fresh. Split this into two tests.`);
    if (kind === 'picture') return { type: 'checkpoint', title: 'picture', args: { name: `step ${i + 1}` }, screen };
    if (kind === 'open_link') { try { return { type: 'deep_link', title: 'link', args: { url: assertDeepLink(String(r.url)) }, screen }; } catch { throw bad(`${where}.url must be a plain link of the app, such as myapp://orders/42.`); } }
    if (kind === 'scroll') {
      if (r.direction !== 'down' && r.direction !== 'up') throw bad(`${where}.direction must be down or up. For a control further down, use scroll_to.`);
      if (!o.size) throw new AgentError('LOOK_FIRST', 'Call get_screen first, so that Vortex knows the size of the screen.');
      const x = Math.round(o.size.width / 2), hi = Math.round(o.size.height * 0.7), lo = Math.round(o.size.height * 0.3), down = r.direction === 'down';
      return { type: 'swipe', title: `scroll ${r.direction}`, args: { from: { x, y: down ? hi : lo }, to: { x, y: down ? lo : hi }, duration: 400 }, screen };
    }
    const parts = partsFrom(r.element, `${where}.element`), fallback = r.fallback === undefined ? undefined : partsFrom(r.fallback, `${where}.fallback`);
    const act = kind === 'tap' || kind === 'long_press';
    const ids = [parts, fallback].flatMap((p) => (p ? [p.by === 'id' ? p.value! : null, p.by === 'scoped' && (!p.inner || p.inner.by === 'id') ? p.inner?.value ?? p.container! : null] : [])).filter((x): x is string => !!x);
    const unseen = act ? ids.find((id) => !o.seen.has(id)) : undefined;
    if (unseen) throw new AgentError('NOT_SEEN', `${where}: Vortex has not seen a control with the id "${unseen}" in this session, so it cannot tell what a tap on it does. Open the screen with it once (get_screen), or use its text.`);
    const known = ids.map((id) => o.seen.get(id)).find(Boolean), words = ids.map((id) => o.seen.get(id)?.words).filter(Boolean).join(' ');
    const target: NonNullable<UiStep['target']> = {
      kind: parts.by === 'scoped' ? 'scoped' : parts.index !== undefined ? 'nth' : parts.by === 'id' ? 'testId' : parts.by, parts, warnings: [], ...(fallback ? { fallback } : {}),
      evidence: { type: known?.type ?? '', identifier: ids[0] ?? '', label: words, text: '', rect: null },
    };
    target.quality = stepConfidence(target) ?? 50;
    const step: UiStep = { type: TYPES[kind as keyof typeof TYPES], title: (parts.value ?? parts.inner?.value ?? parts.anchorText ?? '').split('/').pop()!.slice(0, 80), target, args: {}, pre: act || kind === 'type', mode: 'name', screen };
    if (kind === 'type') {
      if (r.secret_name !== undefined) {
        if (!/^VORTEX_SECRET_[A-Z0-9_]+$/.test(String(r.secret_name))) throw bad(`${where}.secret_name must be the name of a VORTEX_SECRET_... variable.`);
        step.secretEnv = String(r.secret_name);
      } else {
        if (typeof r.text !== 'string' || !r.text || r.text.length > 2000) throw bad(`${where} needs text, or secret_name for a password.`);
        if (hasMask(r.text)) throw bad(`${where}.text is a value that Vortex has hidden.`);
        step.args = { text: r.text };
      }
    }
    if (r.only_if_shown === true && act) step.optional = true;
    return step;
  });
}
