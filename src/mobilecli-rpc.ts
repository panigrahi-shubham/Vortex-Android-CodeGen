// An owned loopback HTTP front end for the existing Mobilecli daemon.
// Live values travel in JSON request bodies, never CLI arguments or temporary files.
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { webviewError } from './webview-inspector.ts';

type Binary = { executable: string; prefixArgs?: string[] };
export function mobilecliBinary(entry: string | null): Binary {
  if (!entry) throw webviewError('Install the supported MobileWright project before running WebView actions.', 'MOBILECLI_MISSING', 501);
  const platforms: Record<string, string> = { linux: 'linux', darwin: 'darwin', win32: 'windows' };
  const arches: Record<string, string> = { x64: 'amd64', arm64: 'arm64' };
  const suffix = platforms[process.platform] && arches[process.arch] ? `${platforms[process.platform]}-${arches[process.arch]}` : null;
  if (!suffix) throw webviewError('This platform does not have a supported Mobilecli binary.', 'MOBILECLI_MISSING', 501);
  try {
    const require = createRequire(entry);
    const pkg = require.resolve(`@mobilenext/mobilecli-${suffix}/package.json`);
    return { executable: path.join(path.dirname(pkg), `mobilecli-${suffix}${process.platform === 'win32' ? '.exe' : ''}`) };
  } catch { throw webviewError('The installed Mobilecli native binary is missing. Reinstall the supported runner.', 'MOBILECLI_MISSING', 501); }
}
export async function callMobilecliRpc(endpoint: string, method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/rpc') throw new Error('Mobilecli live transport must use the owned loopback endpoint.');
  const id = randomUUID();
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!response.ok) throw new Error('RPC transport failed');
    const data = await response.text();
    if (data.length > 4 * 1024 * 1024) throw new Error('RPC response too large');
    const result = JSON.parse(data) as { id?: string; error?: unknown; result?: unknown };
    if (result.id !== id || result.error || !Object.hasOwn(result, 'result')) throw new Error('RPC response invalid');
    return result.result;
  } catch {
    // RPC errors may quote the evaluated expression and input. Do not expose them.
    throw webviewError('Mobilecli did not return a confirmed result. Inspect the page before retrying any action.', 'WEBVIEW_RPC_FAILED');
  }
}

/**
 * A call whose error says what Mobilecli answered. Only for device.network.*: MobileWright's own code reads these messages.
 * Its errors hold an app or a session name, never what the app sent or received.
 */
export async function callNetworkRpc(endpoint: string, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  if (!method.startsWith('device.network.')) throw new Error('Only network calls may use this transport.');
  const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  const reply = await response.json() as { result?: unknown; error?: { code?: number; message?: string; data?: unknown } };
  if (reply.error) throw Object.assign(new Error(typeof reply.error.data === 'string' ? reply.error.data : reply.error.message || 'Mobilecli error'), { code: reply.error.code ?? -32000 });
  return reply.result;
}

export function createMobilecliRpc(resolveBinary: () => Binary) {
  let child: ChildProcess | null = null;
  let endpoint: string | null = null;
  let starting: Promise<void> | null = null;
  const running = (p: ChildProcess) => p.pid !== undefined && p.exitCode === null && p.signalCode === null;
  /** Stops the child through its own handle. As long as it has not ended, its PID cannot belong to another process, so no
   * comparison of the command line is needed. That one could fail, and then the child stayed for ever. */
  async function stop() {
    const target = child;
    endpoint = null; child = null;
    if (!target || !running(target)) return;
    const exited = new Promise<true>(resolve => target.once('exit', () => resolve(true)));
    const within = (ms: number) => Promise.race([exited, new Promise<false>(resolve => { setTimeout(() => resolve(false), ms).unref(); })]);
    target.kill();
    if (!await within(2500)) { target.kill('SIGKILL'); await within(2500); }
  }
  async function start() {
    const binary = resolveBinary();
    const listener = net.createServer();
    const port = await new Promise<number>((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', () => {
        const address = listener.address() as net.AddressInfo;
        listener.close(() => resolve(address.port));
      });
    });
    const processHandle = spawn(binary.executable, [...(binary.prefixArgs || []), 'server', 'start', '--listen', `127.0.0.1:${port}`], { stdio: ['ignore','pipe','pipe'], windowsHide: true });
    child = processHandle;
    // Drain output without logging potential device data.
    processHandle.stdout?.on('data', () => {}); processHandle.stderr?.on('data', () => {});
    let spawnFailed = false;
    processHandle.on('error', () => { spawnFailed = true; });
    const deadline = Date.now() + 10_000;
    try {
      while (Date.now() < deadline) {
        if (spawnFailed || processHandle.exitCode !== null || processHandle.signalCode !== null) throw new Error('RPC server exited');
        try {
          const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500), redirect: 'error' });
          if (response.ok && processHandle.exitCode === null && processHandle.signalCode === null) {
            endpoint = `http://127.0.0.1:${port}/rpc`; return;
          }
        } catch { /* still starting */ }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('RPC server readiness timeout');
    } catch {
      await stop();
      throw webviewError('Could not start the owned Mobilecli loopback transport. Check the installation and host permissions.', 'MOBILECLI_START_FAILED', 503);
    }
  }
  return {
    async ready() {
      if (endpoint && child && child.exitCode === null && child.signalCode === null) return;
      if (!starting) starting = start().finally(() => { starting = null; });
      await starting;
    },
    async call(method: string, params: Record<string, unknown>) {
      if (!endpoint || !child || child.exitCode !== null || child.signalCode !== null) throw webviewError('The owned Mobilecli transport stopped. Inspect the page again.', 'WEBVIEW_RPC_FAILED');
      return callMobilecliRpc(endpoint, method, params);
    },
    async network(method: string, params: Record<string, unknown>, timeoutMs = 20_000) {
      if (!endpoint || !child || child.exitCode !== null || child.signalCode !== null) throw new Error('network session closed: the owned Mobilecli transport stopped');
      return callNetworkRpc(endpoint, method, params, timeoutMs);
    },
    async close() { await starting?.catch(() => {}); await stop(); },
  };
}
