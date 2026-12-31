// Fake server answers while recording: the same rules as the generated test (MobileWright's device.route), applied to
// the app on the phone, so the screens that follow can be recorded.
//
// Everything the app asks for is paused by Mobilecli, matched here and answered or passed on. Nothing is stored: the
// list of addresses the app asked for has no query values, headers or bodies, and is gone when Vortex stops.
import { contentTypeOf, checkNetwork, matchesAddress } from '../public/network-tools.js';
import type { NetworkRule } from './model/recording.ts';

export interface PausedRequest { id: string; url: string; method: string }
export interface NetworkSession {
  fulfill(id: string, response: { status: number; headers?: Record<string, string>; body?: Buffer }): Promise<void>;
  continue(id: string): Promise<void>;
  abort(id: string, errorCode?: string): Promise<void>;
  close(): Promise<void>;
}
export interface NetworkBridge {
  attach(pkg: string, callbacks: { onRequestPaused(request: PausedRequest): void; onSessionLost(error: Error): void }): Promise<NetworkSession>;
}
export interface NetworkStatus {
  /** off: nothing is faked or watched. on: working. waiting: chosen, but not connected to the app now. */
  state: 'off' | 'on' | 'waiting';
  rules: NetworkRule[];
  watching: boolean;
  seen: { method: string; address: string; count: number }[];
  problem: string | null;
}

const MAX_SEEN = 100;
const failure = (message: string, code: string, httpStatus = 409) => Object.assign(new Error(message), { code, httpStatus });

export const RELEASE_BUILD = 'Fake server answers need a debug build of the app, and this is a release build. Ask the developers for a debug build (often called "debug" or "dev"). You can still add the step without trying it.';

/** What the phone or Mobilecli said, in words a tester can act on. */
export function explainNetworkError(error: unknown): Error {
  const text = error instanceof Error ? error.message : String(error);
  if (/not debuggable/i.test(text)) return failure(RELEASE_BUILD, 'RELEASE_BUILD');
  if (/OkHttp/i.test(text) && /not present|getter|3\.9/i.test(text)) return failure('This app does not use OkHttp 3.9 or newer for its requests, so its server answers cannot be faked. Ask the developers how the app talks to its server.', 'NO_OKHTTP');
  if (/not in the foreground/i.test(text)) return failure('Open the app on the phone first, then try again.', 'APP_NOT_OPEN');
  if (/listener is already running/i.test(text)) return failure('Another program is already reading this app\'s requests. Stop the other test or tool, wait a minute, then try again.', 'NETWORK_BUSY');
  if ((error as { httpStatus?: number })?.httpStatus) return error as Error;
  return failure(`Could not connect to the app's requests: ${text}`, 'NETWORK_FAILED', 502);
}

/** The address of a request without its query, so tokens in it are never shown: "/api/orders", or the host for "/". */
export function plainAddress(url: string): string {
  try {
    const u = new URL(url);
    return (u.pathname === '/' ? u.host : u.pathname).slice(0, 500);
  } catch {
    return '';
  }
}

export function createNetworkLive(o: { bridge: () => Promise<NetworkBridge>; check?: (pkg: string) => Promise<void>; log?: (...a: unknown[]) => void; sleep?: (ms: number) => Promise<void> }) {
  const log = o.log ?? (() => {});
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** Newest first, like device.route(). */
  let rules: NetworkRule[] = [];
  let watching = false;
  let session: NetworkSession | null = null;
  let app: string | null = null;
  let problem: string | null = null;
  const seen = new Map<string, NetworkStatus['seen'][number]>();

  const wanted = () => watching || rules.length > 0;
  const status = (): NetworkStatus => ({ state: !wanted() ? 'off' : session ? 'on' : 'waiting', rules: [...rules], watching, seen: [...seen.values()].toReversed(), problem });

  function note(request: PausedRequest) {
    const address = plainAddress(request.url);
    if (!address) return;
    const key = `${request.method} ${address}`, old = seen.get(key);
    seen.delete(key); // the newest one goes last
    seen.set(key, { method: request.method, address, count: (old?.count ?? 0) + 1 });
    if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value!);
  }

  async function answer(request: PausedRequest, on: NetworkSession) {
    note(request);
    try {
      for (const rule of [...rules]) {
        if (!rules.includes(rule) || !matchesAddress(rule.address, request.url)) continue;
        if (rule.once) rules = rules.filter((r) => r !== rule);
        if (rule.answer === 'offline') return await on.abort(request.id, 'internetdisconnected');
        if (rule.answer === 'slow') { await sleep((rule.seconds ?? 5) * 1000); continue; }
        const body = Buffer.from(rule.body ?? '');
        return await on.fulfill(request.id, { status: rule.status ?? 200, ...(rule.answer === 'reply' ? { headers: { 'content-type': contentTypeOf(rule.body ?? '') }, body } : {}) });
      }
      await on.continue(request.id);
    } catch (error) {
      if (on !== session) return; // the connection ended meanwhile
      problem = 'One request of the app could not be answered. Its result may be the real one.';
      log('network: an answer failed:', (error as Error).message);
    }
  }

  async function connect(pkg: string) {
    if (session && app === pkg) return;
    if (session) await disconnect();
    try {
      await o.check?.(pkg);
      let mine: NetworkSession | null = null;
      const early: PausedRequest[] = [];
      let lost = false;
      mine = await (await o.bridge()).attach(pkg, {
        onRequestPaused: (request) => { if (mine) void answer(request, mine); else early.push(request); },
        onSessionLost: (error) => {
          lost = true;
          if (session !== mine) return;
          session = null;
          if (wanted()) problem = 'The connection to the app ended, usually because the app was closed. The app now gets the real answers.';
          log('network: lost:', error.message);
        },
      });
      if (lost) throw new Error('the connection ended at once');
      session = mine; app = pkg; problem = null;
      for (const request of early) void answer(request, mine);
    } catch (error) {
      log('network: could not connect:', (error as Error).message);
      throw explainNetworkError(error);
    }
  }

  async function disconnect() {
    const old = session;
    session = null; app = null;
    await old?.close();
  }

  return {
    status,
    /** Uses one more rule from now on. When the app cannot be reached nothing is kept. */
    async add(pkg: string, args: unknown) {
      const rule = checkNetwork(args);
      await connect(pkg);
      rules = [rule, ...rules];
      return status();
    },
    async watch(pkg: string, on: boolean) {
      if (on) await connect(pkg);
      watching = on;
      if (!wanted()) { problem = null; await disconnect(); }
      return status();
    },
    /** Connects again after the app was closed, with the same rules. */
    async resume(pkg: string) {
      if (wanted()) await connect(pkg);
      return status();
    },
    async reset() {
      rules = []; problem = null;
      if (!watching) await disconnect();
      return status();
    },
    /** Before Vortex closes the app: end the connection properly and keep the rules. */
    async appStopping() {
      if (session) await disconnect().catch((error: Error) => log('network: close:', error.message));
    },
    /** After Vortex opened the app. A problem here must not turn a finished launch into a failed one. */
    async appStarted(pkg: string) {
      if (!wanted()) return;
      try { await connect(pkg); } catch (error) { problem = (error as Error).message; }
    },
    /** Everything off, for a test run, another phone or the end of Vortex. */
    async stop() {
      rules = []; watching = false; problem = null; seen.clear();
      try { await disconnect(); } catch (error) {
        log('network: could not switch off:', (error as Error).message);
        throw failure('The fake server answers could not be switched off on the phone. Wait a minute, then try again.', 'NETWORK_STILL_ON');
      }
    },
  };
}
export type NetworkLive = ReturnType<typeof createNetworkLive>;
