// The connection from the MCP server to the one Vortex that owns the phone. Uses a running Vortex, or starts one.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = 1;

export interface BridgeOptions { port: number; mock: boolean; start: boolean; serverArgs: string[]; stateDir: string }
export class BridgeError extends Error { code: string; constructor(message: string, code = 'VORTEX') { super(message); this.code = code; } }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Bridge {
  #o: BridgeOptions;
  #client: () => string;
  #session: string | null = null;
  #ready: Promise<void> | null = null;
  #beat: NodeJS.Timeout | null = null;
  constructor(o: BridgeOptions, client: () => string) { this.#o = o; this.#client = client; }

  get url() { return `http://127.0.0.1:${this.#o.port}`; }

  async call(op: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      await (this.#ready ??= this.#connect().catch((e) => { this.#ready = null; throw e; }));
      let res: Response;
      try { res = await this.#post(op, { ...body, session: this.#session }); }
      catch (e) {
        // Vortex went away in the middle. What it was doing is unknown, so nothing is sent a second time.
        this.#lost();
        throw new BridgeError(`Vortex stopped while it worked on this (${(e as Error).message}). It is not known whether the action was done. Call lock_device and get_screen to see.`);
      }
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok) return data;
      if (res.status === 401 && data.code === 'NO_SESSION' && attempt === 0) { this.#lost(); continue; }
      throw new BridgeError(String(data.error ?? `Vortex answered ${res.status}`), String(data.code ?? 'VORTEX'));
    }
  }

  async close() {
    if (this.#session) await this.#post('bye', { session: this.#session }, 1500).catch(() => {});
    this.#lost();
  }

  #lost() { this.#session = null; this.#ready = null; if (this.#beat) clearInterval(this.#beat); this.#beat = null; }
  #post(op: string, body: unknown, timeoutMs = 120_000) {
    return fetch(`${this.url}/api/agent/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  }

  async #connect() {
    const until = Date.now() + 30_000;
    let started: { exited: boolean; log: string } | null = null;
    for (;;) {
      const state = await this.#look();
      if (state === 'ok') break;
      if (state === 'none' && (!started || started.exited)) {
        if (started) throw new BridgeError(`Vortex could not start. ${lastLines(started.log)}`);
        if (!this.#o.start) throw new BridgeError(`Vortex is not running on port ${this.#o.port}. Start it with "npm start".`);
        started = this.#start();
      }
      if (Date.now() > until) throw new BridgeError(`Vortex did not become ready in 30 seconds. ${started ? lastLines(started.log) : ''}`);
      await sleep(200);
    }
    const res = await this.#post('hello', { client: this.#client() }, 10_000);
    this.#session = String(((await res.json()) as { session: string }).session);
    this.#beat = setInterval(() => { void this.#post('ping', { session: this.#session }, 8000).catch(() => {}); }, 10_000);
    this.#beat.unref();
  }

  async #look(): Promise<'ok' | 'none' | 'starting'> {
    let res: Response;
    try { res = await fetch(`${this.url}/api/agent/about`, { signal: AbortSignal.timeout(3000) }); }
    catch (e) { return (e as Error).name === 'TimeoutError' ? 'starting' : 'none'; }
    const about = (await res.json().catch(() => ({}))) as { vortex?: boolean; api?: number; mock?: boolean; error?: string };
    if (res.status === 503) return 'starting';
    if (about.vortex !== true) {
      const old = await fetch(`${this.url}/api/config`, { signal: AbortSignal.timeout(3000) }).then(async (r) => !!((await r.json()) as { features?: unknown }).features).catch(() => false);
      throw new BridgeError(old ? 'An older Vortex is running. Close its window and its terminal, then start it again from the updated folder.' : `Another program uses port ${this.#o.port}. Give Vortex another port with --port.`);
    }
    if (about.api !== API) throw new BridgeError('The running Vortex and this MCP server are different versions. Restart Vortex.');
    if (!!about.mock !== this.#o.mock) throw new BridgeError(about.mock ? 'Vortex is running in practice mode (--mock), without a real phone. Close it, or add --mock to this MCP server to practise.' : 'Vortex is running with real phones, but this MCP server was set up for practice mode (--mock). Close Vortex or remove --mock.');
    return 'ok';
  }

  #start() {
    const dir = path.join(this.#o.stateDir, 'agent');
    fs.mkdirSync(dir, { recursive: true });
    const log = path.join(dir, 'vortex.log');
    const out = fs.openSync(log, 'w');
    // It lives on after this client stops, so that the person's window keeps working. It ends itself when nobody uses it.
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js'), '--no-open', '--started-by-ai', '--port', String(this.#o.port), '--state-dir', this.#o.stateDir, ...(this.#o.mock ? ['--mock'] : []), ...this.#o.serverArgs], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    fs.closeSync(out);
    const state = { exited: false, log };
    child.on('exit', () => { state.exited = true; });
    child.on('error', () => { state.exited = true; });
    child.unref();
    return state;
  }
}

function lastLines(file: string): string {
  try { return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-3).join(' ').slice(-500); } catch { return ''; }
}
