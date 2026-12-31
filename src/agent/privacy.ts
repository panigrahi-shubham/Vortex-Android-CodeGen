// Hides private data before a screen, a log or a recording is given to the connected AI: phone numbers, one-time codes,
// emails, card numbers, tokens and passwords. Prices, quantities and dates stay readable, because tests check them.
// Text is replaced; in pictures the control that shows the text is painted over.

import { isEditableControl } from '../../public/input-controls.js';
import { secretValues } from '../reports/secrets.ts';
import type { TreeNode } from '../tree.js';
import type { Image } from '../visual/png.ts';

export interface Masked { text: string; /** What was hidden. Never leaves this process. */ found: string[] }
export interface Box { x: number; y: number; w: number; h: number }

/** Words that announce a one-time code or another secret number. */
const CODE_WORD = /\b(?:otp|one[\s-]?time|passcode|verification code|security code|access code|login code|cvv|cvc|m?pin)\b|ओटीपी|ఓటీపీ/i;
const FIELD_SECRET = /pass(?:word|code|wd)?\b|\bpwd\b|\botp\b|\bm?pin\b|\bcvv\b|\bcvc\b|token|secret/i;
const FIELD_PHONE = /\b(?:phone|mobile|whatsapp|contact (?:no|number))\b/i;
const FIELD_CARD = /\b(?:card (?:no|number)|account (?:no|number)|ifsc|upi)\b/i;

/** "com.app:id/loginOtp-box_1" -> "login otp box 1", so that word rules work on IDs. */
export const idWords = (id: string): string => (id.split('/').pop() ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').toLowerCase().trim();

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Phone numbers and card numbers; null when the digits are something a test may need. */
function numberKind(raw: string, before: string): '[phone]' | '[card]' | null {
  if (/[₹$€£]\s?$|\bRs\.?\s?$|\bINR\s?$/i.test(before)) return null; // a price
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 13 && digits.length <= 19 && !raw.startsWith('+') && luhn(digits)) return '[card]';
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(raw) || /^\d{1,2}[-/]\d{1,2}[-/]\d{4}/.test(raw)) return null; // a date
  if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? '[phone]' : null;
  if (digits.length === 10) return /^[6-9]/.test(digits) || /^\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}$/.test(raw) ? '[phone]' : null;
  if (digits.length === 11) return /^[01]/.test(digits) ? '[phone]' : null;
  if (digits.length === 12) return /^91[6-9]/.test(digits) ? '[phone]' : null;
  return null;
}

const RULES: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [token]'],
  [/(\b(?:pass(?:word|code|wd)?|pwd|token|secret|api[_-]?key|session[_-]?id|access[_-]?key|authorization)["']?\s*[:=]\s*["']?)(?!\[)[^\s,;"'}&]+/gi, '$1[hidden]'],
  [/\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, '[token]'],
  [/\b(?:sk|pk|rk|gsk|gh[opsu]|xox[abprs]|glpat)[-_][\w-]{8,}/gi, '[token]'],
  [/\b(?:AKIA|AIza)[\w-]{12,}/g, '[token]'],
  [/(?<![\w+/=-])(?=[\w+/=-]*\d)(?=[\w+/=-]*[a-z])(?=[\w+/=-]*[A-Z])[\w+/=-]{24,}/g, '[token]'],
  [/(?<![\w-])[0-9a-f]{32,}(?![\w-])/gi, '[token]'],
];

/** `secrets` are values that must never leave, such as the ones in VORTEX_SECRET_* variables. */
export function maskText(text: string, secrets: readonly string[] = secretValues()): Masked {
  const found: string[] = [];
  let out = text;
  for (const s of secrets) if (s.length >= 3 && out.includes(s)) { found.push(s); out = out.split(s).join('[hidden]'); }
  for (const [pattern, replacement] of RULES) {
    out = out.replace(pattern, (...m: unknown[]) => {
      const groups = m.slice(1).filter((x): x is string => typeof x === 'string' && x !== text);
      const kept = replacement.startsWith('$1') ? groups[0] ?? '' : '';
      found.push(String(m[0]).slice(kept.length).trim());
      return replacement.replace('$1', () => kept);
    });
  }
  out = out.replace(/(?<![\w.,-])\+?\(?\d(?:[ ().-]{0,2}\d){7,18}(?![\w]|[.,]\d)/g, (raw: string, at: number, whole: string) => {
    const kind = numberKind(raw, whole.slice(0, at));
    if (kind) found.push(raw);
    return kind ?? raw;
  });
  if (CODE_WORD.test(out)) {
    out = out.replace(/(?<![\w₹$€£.,/-])(?:\d{3}[ -]\d{3}|\d{3,8})(?![\w%]|[.,/-]\d)/g, (raw: string) => { found.push(raw); return '[code]'; });
  }
  return { text: out, found };
}

export const mask = (text: string, secrets?: readonly string[]): string => maskText(text, secrets).text;

/** An ID, a selector or a file name: only what cannot be part of a normal name is hidden. */
export const maskId = (id: string): string => id.replace(RULES[0][0], '[email]').replace(/(?<!\d)[6-9]\d{9}(?!\d)/g, '[phone]').replace(RULES[3][0], '[token]');

/** A value that Vortex has hidden cannot be used as an expected value or a locator. */
export const hasMask = (text: string): boolean => /\[(?:email|token|phone|card|code|hidden)\]/.test(text);

export interface MaskedNode { text: string; label: string; placeholder: string; found: string[] }

/** The text of every control with private data hidden, using what stands next to it ("Your OTP is" above "482913"). */
/** Icon fonts put their pictures into the text, as characters that mean nothing to a reader. */
export const withoutIcons = (s: string) => (/[\uE000-\uF8FF\u{F0000}-\u{10FFFD}]/u.test(s) ? s.replace(/[\uE000-\uF8FF\u{F0000}-\u{10FFFD}]/gu, '').trim() : s);

export function maskNodes(nodes: TreeNode[], secrets: readonly string[] = secretValues()): MaskedNode[] {
  const plain = (n: TreeNode | undefined) => (n ? `${n.text} ${n.label}` : '');
  return nodes.map((n) => {
    const names = `${idWords(n.identifier)} ${n.label} ${n.placeholder}`;
    const found: string[] = [];
    const hideAll = (value: string, word: string) => { if (value) found.push(value); return value ? word : ''; };
    const clean = (value: string) => { const m = maskText(value, secrets); found.push(...m.found); return m.text; };
    const editable = isEditableControl(n);
    // The hint of an empty field is often reported as its text.
    const typed = editable && n.text && n.text !== n.placeholder && n.text !== n.label;
    let text: string;
    if (typed && FIELD_SECRET.test(names)) text = hideAll(n.text, '[hidden]');
    else if (typed && FIELD_PHONE.test(names) && /\d{5}/.test(n.text.replace(/\D/g, ''))) text = hideAll(n.text, '[phone]');
    else if (typed && FIELD_CARD.test(names)) text = hideAll(n.text, '[hidden]');
    else if (/^\s*\d(?:[ -]?\d){0,7}\s*$/.test(n.text) && (CODE_WORD.test(names) || codeNear(n) || digitBox(n))) text = hideAll(n.text, '[code]');
    else text = clean(n.text);
    // A label that repeats the typed value would give it away.
    const label = found.length && n.label && found.includes(n.label) ? '[hidden]' : clean(n.label);
    return { text: withoutIcons(text), label: withoutIcons(label), placeholder: clean(n.placeholder), found };
  });

  function codeNear(n: TreeNode): boolean {
    if (n.parentId === null || n.text.replace(/\D/g, '').length < 4) return false;
    const parent = nodes[n.parentId];
    // Next to it, and not anywhere in a long form: a quantity further down stays readable.
    const at = parent.childIds.indexOf(n.id);
    return CODE_WORD.test(plain(parent)) || parent.childIds.slice(Math.max(0, at - 2), at + 3).some((id) => id !== n.id && CODE_WORD.test(plain(nodes[id])));
  }
  /** A code that is typed into one small box per digit. */
  function digitBox(n: TreeNode): boolean {
    if (n.parentId === null || !isEditableControl(n) || !/^\d$/.test(n.text)) return false;
    return nodes.filter((o) => o.type === n.type && Math.abs(o.rect.y - n.rect.y) < 8 && Math.abs(o.rect.w - n.rect.w) < 8 && isEditableControl(o)).length >= 4;
  }
}

/** Where the picture must be painted over. A container is skipped when controls inside it show the same private text. */
export function privateBoxes(nodes: TreeNode[], masked: MaskedNode[] = maskNodes(nodes)): Box[] {
  const below = (n: TreeNode): string[] => n.childIds.flatMap((id) => [...(area(nodes[id].rect) ? masked[id].found : []), ...below(nodes[id])]);
  return nodes.filter((n) => masked[n.id].found.length && area(n.rect) && !masked[n.id].found.every((f) => below(n).includes(f))).map((n) => n.rect);
}

/** Web areas that show something Vortex cannot read, so it cannot know what is private there. */
export function unreadableAreas(nodes: TreeNode[]): Box[] {
  const readable = (n: TreeNode): boolean => n.childIds.some((id) => !!(nodes[id].text || nodes[id].label) || readable(nodes[id]));
  return nodes.filter((n) => /WebView$/i.test(n.type) && n.visible !== false && area(n.rect) && !readable(n)).map((n) => n.rect);
}

const area = (r: Box) => Math.max(0, r.w) * Math.max(0, r.h);

/** Paints boxes over the picture itself, so the pixels are gone and not only covered. */
export function paintOver(img: Image, boxes: Box[], pad = 4): void {
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x - pad)), x1 = Math.min(img.width, Math.ceil(b.x + b.w + pad));
    const y0 = Math.max(0, Math.floor(b.y - pad)), y1 = Math.min(img.height, Math.ceil(b.y + b.h + pad));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * img.width + x) * 4, edge = x < x0 + 2 || x >= x1 - 2 || y < y0 + 2 || y >= y1 - 2;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = edge ? 20 : 120;
      img.data[i + 3] = 255;
    }
  }
}
