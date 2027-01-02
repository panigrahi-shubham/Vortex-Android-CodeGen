// Talks to the Vortex MCP server the way Claude Code, Codex and Gemini CLI do: one JSON message per line.
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
type Content = { type: string; text?: string; data?: string; mimeType?: string };
export interface ToolAnswer { isError: boolean; content: Content[]; text: string; /** What Vortex says itself. */ own: Record<string, any>; /** The marked block with text from the phone. */ data: Record<string, any>; pictures: Buffer[] }

export async function startMcp(args: string[], env: Record<string, string> = {}, client = 'Test client') {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp', 'start.js'), ...args], { env: { ...process.env, VORTEX_NO_WINDOW: '1', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '', next = 0;
  child.stderr.on('data', (d) => (stderr += d));
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const strange: string[] = [];
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let m: any;
    try { m = JSON.parse(line); } catch { strange.push(line); return; }
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result);
  });
  child.on('exit', (code) => { for (const w of waiting.values()) w.reject(new Error(`MCP server ended (${code}): ${stderr}`)); });
  const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const request = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); send({ id, method, params }); });
  const hello = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: client, version: '1.0' } });
  send({ method: 'notifications/initialized' });
  async function call(name: string, input: object = {}): Promise<ToolAnswer> {
    const r = await request('tools/call', { name, arguments: input });
    const text = r.content.filter((c: Content) => c.type === 'text').map((c: Content) => c.text).join('\n');
    const block = /<phone-data-([0-9a-f]+)>[^\n]*\n([\s\S]*?)\n<\/phone-data-\1>/.exec(text);
    const before = block ? text.slice(0, block.index).trim() : text;
    const own = (() => { try { return JSON.parse(before); } catch { return {}; } })();
    return { isError: !!r.isError, content: r.content, text, own, data: block ? JSON.parse(block[2]) : {}, pictures: r.content.filter((c: Content) => c.type === 'image').map((c: Content) => Buffer.from(c.data!, 'base64')) };
  }
  return { child, hello, request, call, stderr: () => stderr, strange, async stop() { if (child.exitCode !== null) return; const gone = new Promise((r) => child.once('exit', r)); child.stdin.end(); await gone; } };
}
