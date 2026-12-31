// Who is connected, which phone each one has locked, and what the person allowed.

import { randomUUID } from 'node:crypto';
import type { LocatorParts } from '../model/recording.ts';
import type { TreeNode } from '../tree.js';
import type { RiskKind } from './risk.ts';
import type { SeenIds } from './steps.ts';

export class AgentError extends Error {
  code: string;
  httpStatus: number;
  constructor(code: string, message: string, httpStatus = 409) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** The last screen given to a session: what "e12" means. */
export interface SeenScreen {
  id: string;
  /** Phone pixels per picture pixel. */
  scale: number;
  size: { width: number; height: number };
  layout: string;
  nodes: TreeNode[];
  refs: Map<string, { node: TreeNode; parts: LocatorParts | null }>;
  /** A small grey copy of the picture, to see whether a point still looks the same. Never leaves this process. */
  grey: { data: Float32Array; width: number; height: number };
}

export interface Session {
  id: string;
  client: string;
  connectedAt: string;
  seenAt: number;
  serial: string | null;
  app: string | null;
  screen: SeenScreen | null;
  /** A screen that the last action has opened, until the next look: what comes late is found by comparing. */
  opened: { at: number; tree: TreeNode[]; conditions: string } | null;
  /** Phone clock (ms) when the last action started, or when the phone was locked. */
  logsSince: number | null;
  jobs: Set<string>;
  /** Controls with an id that this session has seen, and their words. */
  ids: SeenIds;
}

/** A client that stops without saying so loses its phone after this time. */
export const SESSION_TIMEOUT_MS = 45_000;
export const APPROVAL_TIMEOUT_MS = 5 * 60_000;

export class Sessions {
  #all = new Map<string, Session>();
  #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }

  open(client: string): Session {
    const s: Session = { id: randomUUID(), client: client.replace(/[^\w .()-]/g, '').slice(0, 60) || 'AI client', connectedAt: new Date(this.#now()).toISOString(), seenAt: this.#now(), serial: null, app: null, screen: null, opened: null, logsSince: null, jobs: new Set(), ids: new Map() };
    this.#all.set(s.id, s);
    return s;
  }

  /** Keeps the session alive. Null when it is unknown or has expired. */
  touch(id: unknown): Session | null {
    this.sweep();
    const s = typeof id === 'string' ? this.#all.get(id) : undefined;
    if (s) s.seenAt = this.#now();
    return s ?? null;
  }

  close(id: string): void { this.#all.delete(id); }
  sweep(): void { for (const s of this.#all.values()) if (this.#now() - s.seenAt > SESSION_TIMEOUT_MS) this.#all.delete(s.id); }
  list(): Session[] { this.sweep(); return [...this.#all.values()]; }
  owner(serial: string): Session | null { return this.list().find((s) => s.serial === serial) ?? null; }

  lock(s: Session, serial: string, app: string): void {
    const other = this.owner(serial);
    if (other && other !== s) throw new AgentError('LOCKED', `Another AI session (${other.client}) has locked this phone. Use another phone, or ask the person to release it in the Vortex window.`);
    if (s.serial && s.serial !== serial) throw new AgentError('ALREADY_LOCKED', 'This session has already locked another phone. Call release_device first.');
    if (s.serial !== serial || s.app !== app) { s.screen = null; s.opened = null; s.logsSince = null; }
    s.serial = serial;
    s.app = app;
  }

  release(s: Session): void { s.serial = null; s.app = null; s.screen = null; s.opened = null; s.logsSince = null; }
}

export interface Approval {
  id: string;
  session: string;
  client: string;
  kind: RiskKind;
  /** Plain words for the person: what would happen, where and why Vortex asks. */
  what: string;
  because: string;
  why: string | null;
  app: string | null;
  serial: string;
  /** The exact action. An approval is good for this action only, once. */
  key: string;
  state: 'waiting' | 'allowed' | 'refused' | 'used';
  at: number;
}

export class Approvals {
  #all = new Map<string, Approval>();
  #waiters = new Map<string, Set<() => void>>();
  #now: () => number;
  constructor(now: () => number = Date.now) { this.#now = now; }

  ask(a: Omit<Approval, 'id' | 'state' | 'at'>): Approval {
    this.#sweep();
    const same = [...this.#all.values()].find((x) => x.session === a.session && x.key === a.key && (x.state === 'waiting' || x.state === 'allowed'));
    if (same) return same;
    const made: Approval = { ...a, id: randomUUID(), state: 'waiting', at: this.#now() };
    this.#all.set(made.id, made);
    return made;
  }

  /** Only the Vortex window calls this. */
  decide(id: string, allow: boolean): Approval {
    this.#sweep();
    const a = this.#all.get(id);
    if (!a) throw new AgentError('NO_APPROVAL', 'This question is no longer open.', 404);
    if (a.state === 'waiting') { a.state = allow ? 'allowed' : 'refused'; a.at = this.#now(); this.#wake(id); }
    return a;
  }

  /** Resolves when the person answers, or after `ms`. */
  async wait(id: string, ms: number): Promise<Approval['state']> {
    const a = this.#all.get(id);
    if (!a) return 'refused';
    if (a.state === 'waiting') {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, ms);
        const set = this.#waiters.get(id) ?? new Set();
        this.#waiters.set(id, set.add(done));
        function done() { clearTimeout(timer); set.delete(done); resolve(); }
      });
    }
    return this.#all.get(id)?.state ?? 'refused';
  }

  /** Spends an approval. False unless this exact action was allowed and has not been done yet. */
  use(id: string, key: string): boolean {
    this.#sweep();
    const a = this.#all.get(id);
    if (!a || a.state !== 'allowed' || a.key !== key) return false;
    a.state = 'used';
    return true;
  }

  waiting(): Approval[] { this.#sweep(); return [...this.#all.values()].filter((a) => a.state === 'waiting'); }
  drop(session: string): void { for (const a of this.#all.values()) if (a.session === session) { a.state = 'refused'; this.#wake(a.id); this.#all.delete(a.id); } }

  #wake(id: string) { for (const f of [...(this.#waiters.get(id) ?? [])]) f(); this.#waiters.delete(id); }
  #sweep() { for (const a of this.#all.values()) if (this.#now() - a.at > APPROVAL_TIMEOUT_MS) { this.#wake(a.id); this.#all.delete(a.id); } }
}
