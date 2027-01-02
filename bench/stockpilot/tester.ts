// Stands in for the connected AI and for the person: it calls the MCP tools, and answers the approval questions the way
// a person would do in the Vortex window. It decides nothing by itself; every expected result is written in cases.ts.

import { execFileSync } from 'node:child_process';
import type { ToolAnswer } from '../../test/support/mcp.ts';

export interface Element { ref: string; type: string; text: string; label: string; id: string; disabled: boolean; x: number; y: number; w: number; h: number }
export type Call = (name: string, input?: object) => Promise<ToolAnswer>;
export type By = { id: string } | { text: string } | { label: string };

const unquote = (s: string | undefined) => { try { return s ? JSON.parse(s) as string : ''; } catch { return ''; } };
export function parse(line: string): Element {
  const box = /\[(-?\d+),(-?\d+) (\d+)x(\d+)\]$/.exec(line), head = /^(e\d+) (\S+)/.exec(line);
  const str = '"(?:[^"\\\\]|\\\\.)*"', pick = (re: string) => new RegExp(re).exec(line)?.[1];
  return {
    ref: head?.[1] ?? '', type: head?.[2] ?? '', text: unquote(pick(`^e\\d+ \\S+ (${str})`)), label: unquote(pick(` label=(${str})`)), id: /(?:^| )id=(\S+)/.exec(line.replace(new RegExp(str, 'g'), '""'))?.[1] ?? '',
    disabled: / disabled(?: |$)/.test(line.replace(new RegExp(str, 'g'), '""')), x: Number(box?.[1]), y: Number(box?.[2]), w: Number(box?.[3]), h: Number(box?.[4]),
  };
}
const is = (e: Element, by: By) => ('id' in by ? e.id === by.id : 'text' in by ? e.text === by.text : e.label === by.label);
const toLocator = (by: By) => ('id' in by ? { by: 'id', value: by.id } : 'text' in by ? { by: 'text', value: by.text } : { by: 'label', value: by.label });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Tester {
  screen: Element[] = [];
  /** What Vortex reported by itself while the tester worked. */
  reported: string[] = [];
  actions = 0;
  readonly call: Call;
  private readonly serial: string;
  private readonly app: string;
  private readonly keep: (name: string, r: ToolAnswer) => void;
  constructor(call: Call, serial: string, app: string, keep: (name: string, r: ToolAnswer) => void) { this.call = call; this.serial = serial; this.app = app; this.keep = keep; }

  adb(...args: string[]) { return execFileSync('adb', ['-s', this.serial, ...args], { encoding: 'utf8', timeout: 180_000 }).trim(); }
  private take(r: ToolAnswer) { const e = r.data.elements ?? r.data.after?.elements; if (e) this.screen = (e as string[]).map(parse); return r; }
  async tool(name: string, input: object = {}): Promise<ToolAnswer> {
    const r = this.take(await this.call(name, input));
    if (r.isError) throw new Error(`${name}: ${r.text.slice(0, 400)}`);
    return r;
  }
  async act(input: Record<string, unknown>): Promise<ToolAnswer> {
    let a = await this.call('do_action', { pictures: 'none', ...input });
    // Vortex says what to do: close the keyboard first.
    if (a.isError && a.text.startsWith('BEHIND_KEYBOARD')) { await this.call('do_action', { pictures: 'none', action: 'back' }); a = await this.call('do_action', { pictures: 'none', ...input }); }
    const r = this.take(a);
    if (r.isError) throw new Error(`do_action: ${r.text.slice(0, 400)}`);
    this.actions++;
    if (r.own.action_done !== true) throw new Error(`do_action was not done: ${r.text.slice(0, 400)}`);
    this.problems(r);
    return r;
  }
  private problems(r: ToolAnswer) { for (const p of r.data.screen_problems ?? []) { this.reported.push(`${p.flag}: ${p.what}`); this.keep(`problem-${p.flag}`, r); } }
  /** Looks, and closes the offer that StockPilot shows now and then, as every tester would. */
  async look(): Promise<Element[]> {
    this.problems(await this.tool('get_screen', { picture: false }));
    if (this.get({ id: 'promo-modal-close' })) await this.act({ action: 'tap', locator: toLocator({ id: 'promo-modal-close' }) });
    return this.screen;
  }
  get(by: By): Element | undefined { return this.screen.find((e) => is(e, by)); }
  textOf(id: string): string { const e = this.get({ id }); return e ? e.text || e.label : ''; }
  says(words: string): boolean { return this.screen.some((e) => e.text.includes(words) || e.label.includes(words)); }
  async until(test: () => boolean, ms = 10_000): Promise<boolean> {
    for (const end = Date.now() + ms; ;) { if (test()) return true; if (Date.now() > end) return false; await sleep(400); await this.look(); }
  }
  /** Opens a screen by its link. A shortcut: Vortex has no tool for links, a person would tap there. */
  async open(link: string, id: string): Promise<void> {
    // The same product again would stay as the last case left it: scrolled, with another amount.
    if (link.startsWith('product/')) await this.open('home', 'home-screen');
    this.adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', `'stockpilot://${link}'`, this.app);
    await sleep(700);
    await this.look();
    if (!await this.until(() => !!this.get({ id }), 15_000)) throw new Error(`stockpilot://${link} did not open ${id}`);
  }
  async scrollTo(by: By): Promise<Element> {
    const high = () => Math.max(...this.screen.map((e) => e.y + e.h));
    // Down to the end, then back up to the top.
    for (let i = 0, back = false; i < 24; i++) {
      const e = this.get(by), h = high();
      if (e && e.y > 0.1 * h && e.y + e.h < 0.84 * h) return e;
      const before = JSON.stringify(this.screen.map((x) => [x.id, x.text, x.y]));
      await this.act({ action: 'scroll', direction: (e ? e.y <= 0.1 * h : back) ? 'up' : 'down' });
      if (JSON.stringify(this.screen.map((x) => [x.id, x.text, x.y])) === before) { const last = this.get(by); if (last) return last; if (back) break; back = true; }
    }
    throw new Error(`not found by scrolling: ${JSON.stringify(by)}`);
  }
  async tap(by: By, more: object = {}): Promise<ToolAnswer> { return this.act({ action: 'tap', locator: toLocator(by), ...more }); }
  async scrollAndTap(by: By, more: object = {}): Promise<ToolAnswer> { await this.scrollTo(by); return this.tap(by, more); }
  async type(id: string, text: string): Promise<ToolAnswer> { return this.act({ action: 'type', locator: toLocator({ id }), text }); }
  /** Only right after typing, when the keyboard is open. */
  async closeKeyboard(): Promise<void> { await this.act({ action: 'back' }); }
  async check(name: string): Promise<{ problem: string; sure: string; what: string }[]> {
    const r = await this.tool('check_screen');
    this.keep(`check-${name}`, r);
    return r.data.problems ?? [];
  }

  // ---- flows
  async firstStart(): Promise<void> {
    this.adb('shell', 'pm', 'clear', this.app);
    await this.act({ action: 'open_app', wait_seconds: 20 });
    if (!await this.until(() => !!this.get({ id: 'onboarding-skip-button' }) || !!this.get({ id: 'login-screen' }), 20_000)) throw new Error('the first screen did not come');
    if (this.get({ id: 'onboarding-skip-button' })) await this.tap({ id: 'onboarding-skip-button' });
    await this.until(() => !!this.get({ id: 'login-submit-button' }));
  }
  async signIn(): Promise<void> {
    await this.type('login-email-input', 'buyer@stockpilot.in');
    await this.type('login-password-input', 'Pilot@123');
    await this.closeKeyboard();
    for (let i = 0; ; i++) {
      await this.tap({ id: 'login-submit-button' }, { wait_seconds: 10 });
      if (await this.until(() => !!this.get({ id: 'otp-sms-banner' }), 10_000)) break;
      if (i) throw new Error('the code did not come');
    }
    await this.tap({ id: 'otp-sms-banner' });
    await this.tap({ id: 'otp-verify-button' }, { wait_seconds: 10 });
    if (!await this.until(() => !!this.get({ id: 'home-screen' }), 15_000)) throw new Error('sign-in did not reach the home screen');
    // The app has a switch for its random offer. It would only make the times differ.
    await this.open('qa-lab', 'qa-lab-screen');
    await this.scrollAndTap({ id: 'qa-promo-mode-never' });
  }
  async emptyCart(): Promise<void> {
    await this.open('cart', 'cart-screen');
    if (!this.get({ id: 'cart-clear-button' })) return;
    await this.tap({ id: 'cart-clear-button' });
    await this.tap({ id: 'clear-cart-dialog-confirm' });
    if (!await this.until(() => !!this.get({ id: 'cart-empty' }))) throw new Error('the cart was not emptied');
  }
  /** Puts the smallest allowed amount into an empty cart and opens the cart. */
  async cartWith(sku: string, variant?: string): Promise<void> {
    await this.emptyCart();
    await this.open(`product/${sku}`, 'product-title');
    if (variant) await this.scrollAndTap({ id: `product-variant-${variant}` });
    await this.tap({ id: 'product-add-to-cart-button' });
    await this.open('cart', 'cart-clear-button');
  }
}
