// Puts the phone into a difficult condition (offline, slow, locked, large font, ...) and always brings it back.
// What was set before is written to disk first. So the phone is restored even when Vortex was stopped in between.

import fs from 'node:fs';
import path from 'node:path';
import { assertSerial, type Adb } from '../devices/device-manager.ts';
import { assertPackage } from '../device.js';
import { atomicWrite } from '../project/project.ts';
import { AgentError } from './sessions.ts';

export const CONDITIONS = ['offline', 'slow_network', 'background', 'app_closed', 'locked', 'dark_mode', 'large_font'] as const;
export type Condition = typeof CONDITIONS[number];
/** Stored on disk: how it was. */
interface Entry { condition: Condition; app: string; at: string; before: Record<string, string> }

export interface SetOptions { app: string; network: boolean; emulator: boolean; fontScale?: number; personCanUnlock?: boolean }
export interface RestoreResult { restored: Condition[]; failed: { condition: Condition; why: string }[]; needsPerson: string | null }

const FONT = { usual: 1.3, min: 0.85, max: 2 };
/** About a slow 3G connection, in bytes per second. */
const SLOW = 40_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createConditions(o: { adb: Adb; dir: string; log?: (...a: unknown[]) => void; wait?: (ms: number) => Promise<unknown> }) {
  const wait = o.wait ?? sleep;
  const file = (serial: string) => path.join(o.dir, `${assertSerial(serial).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  const read = (serial: string): Entry[] => { try { return (JSON.parse(fs.readFileSync(file(serial), 'utf8')) as { serial: string; entries: Entry[] }).entries; } catch { return []; } };
  const write = (serial: string, entries: Entry[]) => { if (entries.length) atomicWrite(file(serial), JSON.stringify({ serial, entries }, null, 2)); else fs.rmSync(file(serial), { force: true }); };
  const shell = (serial: string) => {
    assertSerial(serial);
    return async (...args: string[]) => (await o.adb(['-s', serial, 'shell', ...args])).trim();
  };
  type Shell = ReturnType<typeof shell>;

  const setting = async (sh: Shell, table: string, name: string) => { const v = await sh('settings', 'get', table, name); if (!/^[\w.,:-]*$/.test(v)) throw new Error(`Android did not give the setting ${name}.`); return v; };
  const putBack = (sh: Shell, table: string, name: string, v: string) => (v === 'null' || v === '' ? sh('settings', 'delete', table, name) : sh('settings', 'put', table, name, v));
  /** Asks again for a moment: Android needs time to follow. */
  async function until(what: string, ok: () => Promise<boolean>, tries = 20) {
    for (let i = 0; i < tries; i++) { if (await ok()) return; await wait(250); }
    throw new Error(what);
  }
  const night = async (sh: Shell) => /Night mode:\s*(\w+)/i.exec(await sh('cmd', 'uimode', 'night'))?.[1] ?? '';
  const lockState = async (sh: Shell) => {
    const p = await sh('dumpsys', 'window', 'policy');
    const yes = (re: RegExp) => { const m = re.exec(p); return m ? m[1] === 'true' : null; };
    return { showing: yes(/(?:mIsShowing|isKeyguardShowing|\bshowing)=(true|false)/), secure: yes(/(?:mKeyguardSecure|isKeyguardSecure|\bsecure)=(true|false)/) };
  };
  const running = async (sh: Shell, app: string) => (await sh('pidof', app).catch(() => '')) !== '';
  /** A phone with two SIM slots keeps one mobile data setting for each SIM. The plain one then says nothing. */
  const dataOn = async (sh: Shell) => {
    const sim = await setting(sh, 'global', 'multi_sim_data_call'), own = /^\d+$/.test(sim) ? await setting(sh, 'global', `mobile_data${sim}`) : 'null';
    return own === 'null' || own === '' ? setting(sh, 'global', 'mobile_data') : own;
  };
  const flight = (sh: Shell) => setting(sh, 'global', 'airplane_mode_on');
  const online = async (sh: Shell) => ({ wifi: await setting(sh, 'global', 'wifi_on'), data: await dataOn(sh) });
  /** What Android uses now counts more than its settings. */
  const isOffline = async (sh: Shell) => {
    const used = /Active default network:\s*(\S+)/i.exec(await sh('dumpsys', 'connectivity').catch(() => ''))?.[1];
    if (used) return used === 'none';
    const n = await online(sh);
    return n.wifi === '0' && ['0', 'null'].includes(n.data);
  };

  /** Each one: read how it is, change it, check it, and put it back. */
  const kinds: Record<Condition, { before(sh: Shell, s: SetOptions): Promise<Record<string, string>>; set(sh: Shell, s: SetOptions, serial: string): Promise<string>; restore(sh: Shell, e: Entry, serial: string): Promise<void> }> = {
    offline: {
      async before(sh, s) {
        if (s.network) throw new AgentError('WOULD_LOSE_PHONE', 'This phone is connected over Wi-Fi. Going offline would cut it off, and Vortex could not bring it back. Use a USB cable for this check.');
        return { ...await online(sh), flight: await flight(sh) };
      },
      async set(sh) {
        await sh('svc', 'wifi', 'disable'); await sh('svc', 'data', 'disable');
        try { await until('', () => isOffline(sh)); return 'Wi-Fi and mobile data are off.'; } catch { /* some phones need flight mode */ }
        await sh('cmd', 'connectivity', 'airplane-mode', 'enable').catch(() => {});
        await until('Android did not switch the network off. Some phones do not allow it over USB. Switch on flight mode by hand.', () => isOffline(sh));
        return 'The phone is in flight mode, because switching off Wi-Fi and mobile data was not enough. Calls do not reach it until this ends.';
      },
      async restore(sh, e) {
        if (e.before.flight === '0' && await flight(sh) === '1') {
          await sh('cmd', 'connectivity', 'airplane-mode', 'disable');
          await until('Flight mode is still on.', async () => await flight(sh) !== '1');
        }
        // 2 and 3 are Wi-Fi together with flight mode.
        if (e.before.wifi !== '0') await sh('svc', 'wifi', 'enable');
        if (e.before.data !== '0' && e.before.data !== 'null') await sh('svc', 'data', 'enable');
        await until('The network settings are not as they were.', async () => { const n = await online(sh); return (n.wifi === '0') === (e.before.wifi === '0') && (n.data === '1') === (e.before.data === '1'); });
        // Settings come back at once, the connection some seconds later. Not every phone has a network, so this is no fault.
        if (e.before.wifi !== '0' || e.before.data === '1') await until('', async () => /\bVALIDATED\b/.test(await sh('dumpsys', 'connectivity').catch(() => 'VALIDATED')), 60).catch(() => {});
      },
    },
    slow_network: {
      async before(sh, s) {
        const sdk = Number(await sh('getprop', 'ro.build.version.sdk'));
        if (!s.emulator && sdk < 33) throw new AgentError('NOT_POSSIBLE', 'Android can only slow down its network from version 13 on. This phone is older. Use a slow Wi-Fi, or an emulator.');
        const known: Record<string, string> = sdk >= 33 ? { limit: await setting(sh, 'global', 'ingress_rate_limit_bytes_per_second') } : { emulator: 'yes' };
        return known;
      },
      async set(sh, s, serial) {
        if (s.emulator) await o.adb(['-s', serial, 'emu', 'network', 'speed', 'edge']).catch(() => {});
        if (Number(await sh('getprop', 'ro.build.version.sdk')) >= 33) {
          await sh('settings', 'put', 'global', 'ingress_rate_limit_bytes_per_second', String(SLOW));
          if (await setting(sh, 'global', 'ingress_rate_limit_bytes_per_second') !== String(SLOW)) throw new Error('Android did not accept the slow network setting.');
        }
        return `Downloads are limited to about ${SLOW / 1000} KB per second for the whole phone. Uploads and waiting times are not changed.`;
      },
      async restore(sh, e, serial) {
        if (/^emulator-/.test(serial)) await o.adb(['-s', serial, 'emu', 'network', 'speed', 'full']).catch(() => {});
        if (e.before.limit !== undefined) {
          await putBack(sh, 'global', 'ingress_rate_limit_bytes_per_second', e.before.limit === 'null' ? '-1' : e.before.limit);
        }
      },
    },
    background: {
      before: async () => ({}),
      async set(sh) { await sh('input', 'keyevent', 'KEYCODE_HOME'); return 'The app is in the background. Set the condition "normal" to bring it back, and check that it is where it was.'; },
      restore: (sh, e) => open(sh, e.app),
    },
    app_closed: {
      before: async () => ({}),
      async set(sh, s) { await sh('am', 'force-stop', s.app); await until('Android did not close the app.', async () => !(await running(sh, s.app))); return 'The app is closed completely. Set the condition "normal" to open it again.'; },
      restore: (sh, e) => open(sh, e.app),
    },
    locked: {
      async before(sh, s) {
        const l = await lockState(sh);
        if (l.secure !== false && !s.personCanUnlock) throw new AgentError('PERSON_NEEDED', `${l.secure ? 'This phone has a PIN, a pattern or a password' : 'Vortex cannot tell whether this phone has a PIN'}, so it cannot unlock it again. Ask the person whether they can unlock it by hand, then call this again with person_can_unlock.`);
        return { secure: String(l.secure) };
      },
      async set(sh) { await sh('input', 'keyevent', 'KEYCODE_SLEEP'); await wait(1200); return 'The screen is off and the phone is locked. Set the condition "normal" to unlock it, and check that the app is where it was.'; },
      async restore(sh) {
        await sh('input', 'keyevent', 'KEYCODE_WAKEUP'); await wait(400); await sh('wm', 'dismiss-keyguard');
        await until('PERSON: The phone is still locked. Ask the person to unlock it.', async () => (await lockState(sh)).showing !== true, 12);
      },
    },
    dark_mode: {
      async before(sh) { const mode = await night(sh); if (!mode) throw new AgentError('NOT_POSSIBLE', 'This Android version has no dark mode switch.'); return { mode }; },
      async set(sh) { await sh('cmd', 'uimode', 'night', 'yes'); await until('Android did not switch to dark mode.', async () => (await night(sh)) === 'yes'); return 'Dark mode is on. An app that does not support it stays light.'; },
      async restore(sh, e) { if (!/^(?:yes|no|auto|custom_schedule|custom_bedtime|custom)$/.test(e.before.mode)) throw new Error('Unknown dark mode setting.'); const mode = e.before.mode === 'custom' ? 'auto' : e.before.mode; await sh('cmd', 'uimode', 'night', mode); await until('Dark mode is not as it was.', async () => (await night(sh)) === mode); },
    },
    large_font: {
      before: async (sh) => ({ scale: await setting(sh, 'system', 'font_scale') }),
      async set(sh, s) {
        const scale = s.fontScale ?? FONT.usual;
        if (!(scale >= FONT.min && scale <= FONT.max)) throw new AgentError('BAD_INPUT', `font_scale must be ${FONT.min} to ${FONT.max}.`, 400);
        await sh('settings', 'put', 'system', 'font_scale', String(scale));
        await until('Android did not change the font size. Some phones do not allow it over USB.', async () => Number(await setting(sh, 'system', 'font_scale')) === scale);
        return `The font is ${scale} times the normal size.`;
      },
      async restore(sh, e) { await putBack(sh, 'system', 'font_scale', e.before.scale === 'null' ? '1.0' : e.before.scale); },
    },
  };
  async function open(sh: Shell, app: string) {
    await sh('monkey', '-p', assertPackage(app), '-c', 'android.intent.category.LAUNCHER', '1');
  }

  return {
    active: (serial: string): Condition[] => read(serial).map((e) => e.condition),
    /** Phones that still need to be brought back, also from before a restart. */
    pending(): string[] {
      try { return fs.readdirSync(o.dir).filter((f) => f.endsWith('.json')).flatMap((f) => { try { return [(JSON.parse(fs.readFileSync(path.join(o.dir, f), 'utf8')) as { serial: string }).serial]; } catch { return []; } }); } catch { return []; }
    },
    async set(serial: string, condition: Condition, s: SetOptions): Promise<string> {
      assertPackage(s.app);
      const entries = read(serial), sh = shell(serial), kind = kinds[condition];
      const old = entries.find((e) => e.condition === condition);
      const entry = old ?? { condition, app: s.app, at: new Date().toISOString(), before: await kind.before(sh, s) };
      if (!old) write(serial, [...entries, entry]); // before the phone is touched
      try { return await kind.set(sh, s, serial); }
      catch (e) {
        // Half done is worse than not done.
        const r = await this.restore(serial, [condition]);
        throw new AgentError('CONDITION_FAILED', `${(e as Error).message}${r.failed.length ? ` Vortex could not bring the phone back either: ${r.failed[0].why}` : ' The phone is back as it was.'}`);
      }
    },
    /** Newest first. What fails stays on the list, so that it can be tried again. */
    async restore(serial: string, only?: Condition[]): Promise<RestoreResult> {
      const result: RestoreResult = { restored: [], failed: [], needsPerson: null }, sh = shell(serial);
      // Unlock first: on a locked phone nothing else can be seen.
      const todo = read(serial).filter((e) => !only || only.includes(e.condition)).reverse().sort((a, b) => Number(b.condition === 'locked') - Number(a.condition === 'locked'));
      for (const e of todo) {
        try {
          await kinds[e.condition].restore(sh, e, serial);
          write(serial, read(serial).filter((x) => x.condition !== e.condition));
          result.restored.push(e.condition);
        } catch (err) {
          const why = (err as Error).message;
          if (why.startsWith('PERSON: ')) result.needsPerson = why.slice(8);
          result.failed.push({ condition: e.condition, why: why.replace(/^PERSON: /, '') });
          o.log?.('[ai]', `could not end "${e.condition}" on ${serial}: ${why}`);
        }
      }
      return result;
    },
  };
}
export type Conditions = ReturnType<typeof createConditions>;

/** The practice phone: remembers the settings and answers like Android. Nothing on its screen changes. */
export function practiceAdb(): Adb {
  const settings = new Map<string, string>([['global wifi_on', '1'], ['global mobile_data', '1'], ['global ingress_rate_limit_bytes_per_second', '-1'], ['system font_scale', '1.0']]);
  let mode = 'no', locked = false, open = true;
  return async (args) => {
    const a = args.slice(args.indexOf('shell') + 1), key = `${a[2]} ${a[3]}`;
    if (a[0] === 'settings') { if (a[1] === 'get') return settings.get(key) ?? 'null'; if (a[1] === 'put') settings.set(key, a[4]); else settings.delete(key); return ''; }
    if (a[0] === 'svc') { settings.set(a[1] === 'wifi' ? 'global wifi_on' : 'global mobile_data', a[2] === 'enable' ? '1' : '0'); return ''; }
    if (a[0] === 'cmd' && a[1] === 'uimode') { if (a[3]) mode = a[3]; return `Night mode: ${mode}`; }
    if (a[0] === 'getprop') return '34';
    if (a[0] === 'dumpsys') return a[1] === 'window' ? `showing=${locked} secure=false` : a[1] === 'input_method' ? 'mInputShown=false' : 'VALIDATED';
    if (a[0] === 'input') { if (a[2] === 'KEYCODE_SLEEP') locked = true; return ''; }
    if (a[0] === 'wm') { locked = false; return ''; }
    if (a[0] === 'am') { open = false; return ''; }
    if (a[0] === 'monkey') { open = true; return ''; }
    if (a[0] === 'pidof') return open ? '4711' : '';
    return '';
  };
}
