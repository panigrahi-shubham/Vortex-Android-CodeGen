import { runChecks } from './doctor.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { exec, spawn } from 'node:child_process';
import { appNodes, screenNodes, hashNodes, detectPackage, toNested } from './tree.js';
import { annotate } from './locators.js';
import { suggest } from './suggest.js';
import { generate } from './codegen.js';
import { createRealDevice, createMockDevice, makeLock, assertPackage } from './device.js';
import { checkLocalRequest } from './http-guard.js';
import { acquireRecorderOwner } from './recorder-owner.js';
import { randomUUID, createHash } from 'node:crypto';
import { observeCompletedAction } from './action-result.js';
import { createDraftStore } from './draft-store.js';
import { isEditableControl } from '../public/input-controls.js';
import { validateAdbArgs, adbTimeout } from '../public/adb-tools.js';
import { checkLaunchValues } from '../public/launch-values.js';
import { captureEvidence } from './capture-evidence.js';
import { performDomAction } from '../public/webview-action.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const VERSION=JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8')).version;

// ---- CLI / env options -------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, env, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : process.env[env] || dflt;
};
const opts = {
  mock: flag('mock'),
  port: Number(opt('port', 'PORT', 4700)),
  pkg: opt('pkg', 'PKG', 'com.yourname.tradehub'),
  serial: opt('device', 'DEVICE', ''),
  mobilecliDevice: opt('mobilecli-device','MOBILECLI_DEVICE',''),
  outDir: path.resolve(opt('out', 'OUT_DIR', path.join(ROOT, 'generated'))),
  treeCmd: opt('tree-cmd', 'TREE_CMD', 'mobilecli dump ui'),
  treeSource: opt('tree-source', 'TREE_SOURCE', 'auto'), // auto | mobilecli | uiautomator
  noOpen: flag('no-open'),
  startedByAi: flag('started-by-ai'), // src/mcp started this process: open the window only when needed, end when unused
  stateDir: path.resolve(opt('state-dir', 'VORTEX_STATE_DIR', path.join(ROOT, '.vortex'))),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[vortex]', ...a);

const oneAtATime = makeLock();
const draftLock = makeLock();
const drafts = createDraftStore(opts.stateDir);

// Project, run and device services need Node.js 22.18+ (TypeScript type stripping).
// On older Node the recorder itself keeps working; only those panels report that they are unavailable.
let vortex = null;
let agent = null; // the API for the MCP server (src/mcp)
let connectionDevices;
let webviews;
let webviewRead;
let locatorAi;
let locatorSearch = null; // AbortController of the running "Suggest better locator"
let mockWebHost;
let webActionJournal;
let liveWebviewRpc;
let liveNetwork; // fake server answers on the phone while recording
let mockNetwork;
let connectionHint;
let assertConnectionSerial;
let vortexUnavailable = null;
let ready = false;
let recorderOwner;
let stateOwner;
async function initialize() {
  try {
  const { createDeviceManager, connectionHint: hint, assertSerial } = await import('./devices/device-manager.ts');
  connectionDevices = createDeviceManager(); connectionHint = hint; assertConnectionSerial = assertSerial;
  const { createWebviewInspector, runMobilecliRead } = await import('./webview-inspector.ts');
  const { createWebActionJournal } = await import('./webview-actions.ts');
  const { createMobilecliRpc, mobilecliBinary } = await import('./mobilecli-rpc.ts');
  webActionJournal = createWebActionJournal(opts.stateDir);
  liveWebviewRpc = createMobilecliRpc(() => mobilecliBinary(localMobilecli()));
  const { createNetworkLive, RELEASE_BUILD } = await import('./network-live.ts');
  if (opts.mock) { const app = await import('../test/fixtures/network-app.mjs'); mockNetwork = { ...app, app: app.createNetworkApp({ attachError: () => process.env.VORTEX_FAKE_NETWORK_ERROR || null }) }; }
  liveNetwork = createNetworkLive({ log, bridge: networkBridge, check: async (pkg) => {
    if (await (await getDevice()).isDebuggable?.(pkg) === false) throw Object.assign(new Error(RELEASE_BUILD), { httpStatus: 409, code: 'RELEASE_BUILD' });
  } });
  webviewRead = runMobilecliRead;
  webviews = createWebviewInspector(readWebview);
  locatorAi = { ...(await import('./locator-ai/config.ts')), ...(await import('./locator-ai/android.ts')) };
  const { createVortex } = await import('./vortex/index.ts');
  vortex = await createVortex({ root: ROOT, stateDir: opts.stateDir, mock: opts.mock, log });
  const { createAgent } = await import('./agent/index.ts');
  const phones = new Map();
  /** The phone an AI session has locked. It can be another one than the phone in the recorder window. */
  const phoneOf = async (serial) => {
    if (serial === currentSerial()) return getDevice();
    if (!phones.has(serial)) phones.set(serial, await createRealDevice({ serial, treeCmd: opts.treeCmd, treeSource: opts.treeSource, mobilecli: localMobilecli(), log }));
    return phones.get(serial);
  };
  agent = createAgent({
    mock: opts.mock, stateDir: vortex.stateDir, url: `http://localhost:${opts.port}`, leases: vortex.leases, runner: vortex.mwRunner, recorder: recorderContext,
    listDevices: async () => (await connectionStatus(false)).devices,
    phone: phoneOf,
    readWebview: async (serial, args) => readWebviewOf(await phoneOf(serial), args),
    webviews: (serial) => createWebviewInspector(async (args) => readWebviewOf(await phoneOf(serial), args)),
    saveProject: vortex.saveProject, startRun: async (body, ctx) => { await stopFakeAnswers(); return vortex.startRun(body, ctx); },
    selectRecorder: (serial, app) => oneAtATime(async () => {
      assertPackage(app);
      if (currentSerial()) vortex.leases.assertFree(currentSerial());
      vortex.leases.assertFree(serial);
      await liveNetwork?.stop().catch(() => {});
      if (serial !== currentSerial()) { opts.serial = serial; opts.mobilecliDevice = ''; device = undefined; }
      opts.pkg = app;
      invalidateConnectionScreen();
    }),
    phoneUsed: (serial) => { if (serial === currentSerial()) { webviews.invalidate(); invalidateConnectionScreen(); } },
    recorderScreen: () => (state.invalid ? null : state.screenId ?? null),
    openWindow, log,
  });
  } catch (e) {
  vortexUnavailable = `MobileWright services are unavailable: it needs Node.js 22.18 or newer (this is ${process.version}). ${e.message.split('\n')[0]}`;
  log(vortexUnavailable);
  }
}
let device;
let state = { nodes: [], size: { width: 1080, height: 2400 } };

function localMobilecli() {
  for (const start of [opts.outDir, ROOT]) {
    let dir = start;
    for (;;) {
      const entry = path.join(dir, 'node_modules', 'mobilecli', 'index.js');
      if (fs.existsSync(entry)) return entry;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

/** The app's requests, through MobileWright's own code and the Mobilecli that Vortex owns. */
async function networkBridge() {
  if (opts.mock) return mockNetwork.app.bridge;
  const entry = localMobilecli();
  let make;
  try { make = (await import(pathToFileURL(createRequire(entry).resolve('@mobilewright/protocol')).href)).mobilecliNetworkBridge; } catch { /* not installed */ }
  if (!make) throw Object.assign(new Error('Fake server answers need MobileWright 1.6 or newer. Run npm ci in the Vortex folder (and in your output project), then start Vortex again.'), { httpStatus: 409, code: 'RUNNER_TOO_OLD' });
  const dev = await getDevice();
  await liveWebviewRpc.ready();
  return make((method, params, timeoutMs) => dev.mobilecliId().then((deviceId) => liveWebviewRpc.network(method, { deviceId, ...params }, timeoutMs)));
}

async function getDevice() {
  if (device) return device;
  device = opts.mock
    ? createMockDevice(path.join(ROOT, 'samples'))
    : await createRealDevice({ serial: opts.serial, mobilecliDevice:opts.mobilecliDevice, treeCmd: opts.treeCmd, treeSource: opts.treeSource, mobilecli: localMobilecli(), log });
  return device;
}

/** Fake server answers of the recorder end before a test run or an action of the AI: both need the real app. */
async function stopFakeAnswers() {
  if (liveNetwork && liveNetwork.status().state !== 'off') await oneAtATime(() => liveNetwork.stop());
}

function openWindow() {
  if ((opts.noOpen && !opts.startedByAi) || process.env.VORTEX_NO_WINDOW) return;
  const url = `http://localhost:${opts.port}`;
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
}

const readWebview = async (args) => readWebviewOf(await getDevice(), args, state.raw || []);

async function readWebviewOf(dev, args, raw) {
  if (opts.mock) {
    const fixture = await import('../test/fixtures/webview-host.mjs');
    if (args[0] === 'list') return (raw ?? await dev.tree()).some(n => /WebView$/i.test(n.type))
      ? [{ id: 'sample-insights', url: fixture.WEBVIEW.url, title: fixture.WEBVIEW.title, bounds: fixture.WEBVIEW.nativeBounds }] : [];
    if (!mockWebHost) mockWebHost = await fixture.openWebView(path.join(ROOT, 'samples'));
    return mockWebHost.page.evaluate(args[2]);
  }
  if (dev.source !== 'mobilecli' || opts.treeCmd !== 'mobilecli dump ui') throw Object.assign(new Error('DOM inspection uses the existing Mobilecli owner. Start with the default tree command and --tree-source mobilecli; do not mix it with uiautomator or another inspector.'), { httpStatus: 409, code: 'WEBVIEW_SOURCE_CONFLICT' });
  return webviewRead(localMobilecli(), await dev.mobilecliId(), args);
}

/** An action of the connected AI takes a few seconds. The person's click waits for it instead of failing. */
async function afterAi(serial) {
  for (const until = Date.now() + 20_000; serial && vortex?.leases.holder(serial)?.kind === 'agent' && Date.now() < until;) await sleep(100);
}

async function withRecorder(fn) {
  return oneAtATime(async () => {
    const dev = await getDevice();
    await afterAi(dev.serial);
    const release = vortex?.leases.acquire(dev.serial, { kind: 'recorder', id: randomUUID(), label: 'Recording' });
    let result;
    try { result = await fn(); } finally { release?.(); }
    return result;
  });
}

function invalidateConnectionScreen() {
  state = { nodes: [], raw: [], size: state.size, invalid: true, screenId: randomUUID() };
}

/** `watch`: also notice that the recorder's phone is gone. */
async function connectionStatus(watch = true) {
  let devices;
  try { devices = opts.mock ? [{ serial: 'mock-device', state: 'device', transport: 'simulated', model: 'Sample phone' }] : await connectionDevices.list(); }
  catch (error) { if (watch) invalidateConnectionScreen(); throw error; }
  const current = currentSerial();
  const selected = devices.find(d => d.serial === current);
  if (watch && ((current && !selected) || (selected && selected.state !== 'device'))) invalidateConnectionScreen();
  return { mock: opts.mock, current, mobilecliDevice: opts.mobilecliDevice, state: selected?.state || (current ? 'missing' : 'unselected'),
    devices: devices.map(d => ({ ...d, hint: connectionHint(d.state) })),
    hint: selected ? connectionHint(selected.state) : current ? connectionHint('missing') : 'Select a ready device. Local USB devices must be attached to this server; cloud use needs a reachable debugging address.' };
}

function pngSize(buf) {
  if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  return null;
}

let pkgChangedFrom = null;

const currentSerial = () => (device ? device.serial : opts.mock ? 'mock-device' : opts.serial || null);
const recorderContext = {
  outDir: () => opts.outDir,
  pkg: () => opts.pkg,
  size: () => state.size || null,
  serial: currentSerial,
  activity: () => state.activity || null,
  nativeTypes: () => [...new Set((state.raw || []).map((n) => n.type))],
  screenshot: () => state.shot || null,
};

function annotatedApp(rawNodes, activity) {
  // Dialogs and sheets of the app carry no package name, so the activity has to say that the app is in front.
  let nodes = (activity?.startsWith(`${opts.pkg}/`) ? screenNodes : appNodes)(rawNodes, opts.pkg);
  if (!nodes.length) {
    // Inspect another foreground app without replacing the configured launch target.
    const found = detectPackage(rawNodes);
    // A test fixture commonly terminates the app during cleanup. Do not mistake
    // the Android home screen for a newly selected application and overwrite the
    // configured package; the next run must still launch the selected app.
    const isLauncher = !!found && /(?:^|\.)(?:launcher|launcher3|nexuslauncher)(?:$|\.)/i.test(found);
    if (found && found !== opts.pkg && !isLauncher) {
      log(`package "${opts.pkg}" not found on screen; inspecting "${found}" while keeping the launch target`);
      // Inspect the foreground screen without changing the user's launch target.
      // Otherwise opening Settings or a picker makes Launch app launch that app.
      nodes = appNodes(rawNodes, found);
    }
  }
  annotate(nodes, opts.pkg);
  return nodes;
}

async function capture(settledRaw) {
  const dev = await getDevice();
  const began=performance.now();
  try {
  const {shot,raw,activity,capturedAt}=await captureEvidence(dev,settledRaw);
  const nodes = annotatedApp(raw, activity);
  const size = pngSize(shot) || (await dev.size());
  state = { nodes, size, raw, shot, activity, capturedAt, screenId: randomUUID(), captureMs: Math.round(performance.now()-began) };
  return payload(shot, nodes, size, dev, activity);
  } catch(error) {
    state={...state,nodes:[],raw:[],invalid:true,screenId:randomUUID()};
    throw error;
  }
}

// "Suggest better locator": reads the phone, changes nothing on it, and leaves the picture in the recorder as it is.
async function suggestLocator(body, signal) {
  const step = body.step;
  if (!step || typeof step !== 'object' || typeof step.type !== 'string') throw Object.assign(new Error('Choose a step first.'), { httpStatus: 400 });
  const config = locatorAi.readConfig(ROOT);
  const found = await locatorAi.suggestForStep({
    step, pkg: opts.pkg, signal,
    exclusive: withRecorder,
    async readScreen() {
      const dev = await getDevice();
      const raw = await readTree(dev);
      const activity = await Promise.resolve(dev.activity?.()).catch(() => null);
      return { nodes: annotatedApp(raw, activity), activity };
    },
    webviews: { list: () => webviews.list(), evaluate: (id, script) => readWebview(['eval', id, script]) },
    providers: locatorAi.makeProviders(config),
    secrets: (Array.isArray(body.typed) ? body.typed : []).filter((v) => typeof v === 'string'),
  });
  return { ...found, notes: [...config.problems, ...found.notes], locators: found.locators.map(({ code, score, reason, source, target }) => ({ code, score, reason, source, target })) };
}

async function previewCapture(dev){
  const began=performance.now(),shot=await dev.screenshot();
  const size=pngSize(shot)||await dev.size();
  state={...state,nodes:[],raw:[],shot,size,invalid:true,screenId:randomUUID()};
  return {img:'data:image/png;base64,'+shot.toString('base64'),width:size.width,height:size.height,pkg:opts.pkg,device:dev.serial,source:'preview',nodes:[],screenId:state.screenId,previewOnly:true,capturedAt:new Date().toISOString(),captureMs:Math.round(performance.now()-began)};
}

const readTree = (dev) => dev.tree();

function payload(shot, nodes, size, dev, activity) {
  const changed = pkgChangedFrom;
  pkgChangedFrom = null;
  return {
    screenId: state.screenId,
    pkgChangedFrom: changed,
    img: 'data:image/png;base64,' + shot.toString('base64'),
    width: size.width,
    height: size.height,
    pkg: opts.pkg,
    source: dev.source,
    device: dev.serial,
    activity: activity || null,
    captureMs: state.captureMs,
    capturedAt: state.capturedAt,
    appVisible: nodes.length > 0,
    nodes: nodes.map((n) => ({
      id: n.id,
      parentId: n.parentId,
      depth: n.depth,
      type: n.type,
      text: n.text,
      label: n.label,
      identifier: n.identifier,
      placeholder: n.placeholder,
      rect: n.rect,
      checked: n.checked,
      enabled: n.enabled,
      selected: n.selected,
      visible: n.visible,
      target: n.target,
      options: n.options,
    })),
  };
}

// Poll the tree until two consecutive dumps match. Returns the elapsed time so slow screens can be flagged.
async function settle(dev, maxMs = 8000) {
  const t0 = Date.now();
  let prev = null;
  let raw;
  let matched=false;
  await sleep(250);
  for (;;) {
    raw = await readTree(dev);
    const nodes = screenNodes(raw, opts.pkg);
    const h = hashNodes(nodes);
    if (prev !== null && h === prev) {matched=true;break;}
    prev = h;
    if (Date.now() - t0 > maxMs) break;
    await sleep(300);
  }
  return { ms: Date.now() - t0, raw, stable:matched };
}

async function action(body) {
  const dev = await getDevice();
  const began=performance.now();
  if (state.invalid && body.kind!=='adb_command') throw Object.assign(new Error('The screen is no longer current. Refresh before recording another action.'), { httpStatus: 409, code: 'STALE_SCREEN' });
  if (body.screenId && body.screenId !== state.screenId) throw Object.assign(new Error('The screen changed in another view. Refresh before recording this action.'), { httpStatus: 409, code: 'STALE_SCREEN' });
  const before = state.nodes;
  const beforeShot = state.shot;
  let commandOutput;
  if(body.kind==='type_focused'){
    if(!state.screenId||!body.screenId)throw Object.assign(new Error('Refresh before typing into the focused field.'),{httpStatus:409,code:'STALE_SCREEN'});
    if(typeof body.text!=='string'||!body.text.length||body.text.length>4096||/[^\x20-\x7e]/.test(body.text))throw Object.assign(new Error('Quick type accepts 1–4096 printable ASCII characters; use Type on a field for other input.'),{httpStatus:400});
  }
  if (['tap','doubletap','longpress','text','clear','swipe'].includes(body.kind)) {
    if (!state.screenId || !body.screenId) throw Object.assign(new Error('Refresh and supply the current screen before a device action.'),{httpStatus:409,code:'STALE_SCREEN'});
    if (![body.x,body.y].every(Number.isFinite) || body.x<0 || body.y<0 || body.x>=state.size.width || body.y>=state.size.height) throw Object.assign(new Error('The action coordinates are outside the captured screen.'),{httpStatus:400,code:'BAD_COORDINATES'});
  }
  const launchValues = checkLaunchValues(body.launchValues); // before anything happens on the phone
  switch (body.kind) {
    case 'adb_command': {
      let args;
      let timeout;
      try{args=validateAdbArgs(body.commandArgs);timeout=adbTimeout(body.timeoutMs);}catch(error){throw Object.assign(error,{httpStatus:400});}
      const output=await dev.adbCommand(args,timeout);
      const binary=output.includes(0)||output.subarray(1,4).toString()==='PNG';
      commandOutput=binary?{binary:true,bytes:output.length,base64:output.length<=8*1024*1024?output.toString('base64'):null}:{binary:false,text:output.toString('utf8').slice(0,65536),truncated:output.length>65536};
      break;
    }
    case 'web': throw Object.assign(new Error('DOM recording is unavailable in this MobileWright recorder. Use exposed text/ID or explicit coordinates.'), { httpStatus: 422 });
    case 'type_focused':
      try { await dev.text(body.text); }
      catch { throw new Error('Quick type failed. Check the ADB connection and focused input; the value has been omitted from this error.'); }
      break;
    case 'tap': await dev.tap(body.x, body.y); break;
    case 'doubletap': await dev.doubletap(body.x, body.y); break;
    case 'longpress': await dev.longpress(body.x, body.y); break;
    case 'swipe': await dev.swipe(body.x, body.y, body.x2, body.y2, body.duration || 350); break;
    case 'text': {
      const input = state.nodes.find((n) => n.id === body.nodeId);
      if (!input || input.visible===false || !isEditableControl(input) || !input.target?.parts || input.target.kind === 'coordinate' || input.target.viaAncestor) {
        throw new Error('Refresh and choose an editable field with a replayable locator before typing.');
      }
      await dev.replaceText(input.rect.x + input.rect.w / 2, input.rect.y + input.rect.h / 2);
      await dev.text(body.text);
      break;
    }
    case 'key': await dev.key(body.key); break;
    case 'clear': await dev.clearText(body.x, body.y, body.length); break;
    case 'hide_keyboard': await dev.hideKeyboard(); break;
    case 'launch_app': await dev.launchApp(opts.pkg, launchValues); await liveNetwork?.appStarted(opts.pkg); break;
    case 'restart_app': await liveNetwork?.appStopping(); await dev.closeApp(opts.pkg); await dev.launchApp(opts.pkg, launchValues); await liveNetwork?.appStarted(opts.pkg); break; // not a recorded step
    case 'close_app': await liveNetwork?.appStopping(); await dev.closeApp(opts.pkg); break;
    case 'deep_link': await dev.openUrl(body.url, opts.pkg); break;
    case 'scroll': {
      const { width, height } = state.size;
      await dev.swipe(Math.round(width / 2), Math.round(height * 0.7), Math.round(width / 2), Math.round(height * 0.3), 400);
      break;
    }
    default: throw new Error('unknown action ' + body.kind);
  }
  if (mockNetwork && body.kind === 'tap') void mockNetwork.app.request(mockNetwork.PRODUCTS_URL); // the sample app loads its list
  const actionMs=Math.round(performance.now()-began);
  if(body.previewAfter===true)return observeCompletedAction(async()=>{
    await sleep(150);const preview=await previewCapture(dev);
    return {actionCompleted:true,screen:null,preview,output:commandOutput,timings:{actionMs,captureMs:preview.captureMs,totalMs:Math.round(performance.now()-began),policy:'preview',stable:false}};
  },()=>{state={...state,nodes:[],raw:[],invalid:true,screenId:randomUUID()};});
  if(body.kind==='adb_command'&&body.captureAfter!==true){
    state={...state,nodes:[],raw:[],invalid:true,screenId:randomUUID()};
    return {actionCompleted:true,captureSkipped:true,screen:null,output:commandOutput,timings:{actionMs,captureMs:0,totalMs:Math.round(performance.now()-began),policy:'none',stable:false}};
  }
  return observeCompletedAction(async () => {
    const policy=body.capturePolicy==='stable'?'stable':'fast';
    const observedAt=performance.now();
    const settled = policy==='stable'?await settle(dev):null;
    if (!settled) await sleep(150);
    const screen = await capture(settled?.raw);
    const raw = ['swipe', 'scroll', 'hide_keyboard', 'checkpoint'].includes(body.kind) ? [] : suggest(before, state.nodes, state.size.height);
    const suggestions = vortex ? vortex.refineSuggestions(raw) : raw;
    const screenChange = vortex ? vortex.changeBetween(beforeShot, state.shot) : null;
    return { screen, ...(commandOutput?{output:commandOutput}:{}), settleMs: Math.round(performance.now()-observedAt), suggestions, screenChange, timings:{actionMs,captureMs:screen.captureMs,totalMs:Math.round(performance.now()-began),policy,stable:settled?.stable??false} };
  }, () => {
    state = { ...state, nodes: [], raw: [], screenId: randomUUID(), invalid: true };
  });
}

// ---- HTTP ---------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes=0;
    req.on('data', (c) => {bytes+=c.length;if(bytes>10*1024*1024){reject(Object.assign(new Error('Request exceeds 10 MB.'),{httpStatus:413}));return;}chunks.push(c);});
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(JSON.stringify(obj));
};

const safeName = (s) => String(s || 'recorded-flow').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'recorded-flow';

const server = http.createServer(async (req, res) => {
  if (!ready) {
    // A browser opened during start-up waits here and loads the recorder by itself.
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(503, { 'Content-Type': MIME['.html'], 'Retry-After': '1', 'Cache-Control': 'no-store' });
      return res.end('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="1"><title>Starting Vortex</title><body style="background:#12161d;color:#e7ebf2;font:16px system-ui;padding:40px">Starting the recorder. This page opens it when it is ready.');
    }
    return json(res, 503, { error: 'Recorder is starting. Retry shortly.' });
  }
  const url = new URL(req.url, 'http://localhost');
  const blocked = checkLocalRequest(req, opts.port);
  if (blocked) {
    log(blocked);
    return json(res, 403, { error: blocked });
  }
  try {
    if (url.pathname.startsWith('/api/webviews')) {
      if (!vortex || !webviews) return json(res, 501, { error: vortexUnavailable || 'WebView services unavailable.' });
      const receiptMatch = /^\/api\/webviews\/actions\/([A-Za-z0-9-]{16,64})$/.exec(url.pathname);
      if (req.method === 'GET' && receiptMatch) {
        const receipt = webActionJournal.get(receiptMatch[1]);
        return json(res, receipt ? 200 : 404, receipt ? { receipt, current: { appPackage: opts.pkg, serial: currentSerial() } } : { error: 'No saved receipt for this action. Inspect the app before deciding whether to perform a new action.' });
      }
      if (req.method === 'POST' && url.pathname === '/api/webviews/execute') {
        const body = await readBody(req);
        return json(res, 200, await withRecorder(async () => {
          const result = await webActionJournal.execute({
            body, appPackage: opts.pkg, serial: currentSerial(),
            prepare: async () => {
              const prepared = await webviews.prepare(body, state.invalid ? undefined : state.screenId);
              prepared.step.screen = { name: 'WebView', activity: state.activity || null };
              return prepared;
            },
            ready: async () => {
              if (opts.mock) return;
              const dev = await getDevice();
              if (dev.source !== 'mobilecli' || opts.treeCmd !== 'mobilecli dump ui') throw Object.assign(new Error('Live DOM actions require the existing default Mobilecli owner.'), { httpStatus: 409 });
              await liveWebviewRpc.ready();
            },
            invalidate: () => { webviews.invalidate(); invalidateConnectionScreen(); },
            dispatch: async (prepared, value) => {
              const command = { action: prepared.step.type, selector: prepared.selector, ...prepared.expected, value };
              const expression = `(${performDomAction.toString()})(${JSON.stringify(command)})`;
              if (opts.mock) return mockWebHost.page.evaluate(expression);
              const dev = await getDevice();
              return liveWebviewRpc.call('device.webview.evaluate', { deviceId: await dev.mobilecliId(), id: prepared.viewId, expression });
            },
            observe: async prepared => {
              const screen = await capture();
              try { return { screen, inspection: { ...(await webviews.inspect(prepared.viewId, state.screenId, state.raw)), simulated: opts.mock } }; }
              catch { return { screen, inspection: null, needsRefresh: true, warning: 'Action completed. The page changed or DOM refresh was unavailable; find and inspect the intended page before continuing.' }; }
            },
          });
          return { ...result, current: { appPackage: opts.pkg, serial: currentSerial() } };
        }));
      }
      if (req.method === 'GET' && url.pathname === '/api/webviews') return json(res, 200, await withRecorder(async () => {
        webviews.invalidate();
        const screen = await capture();
        const pages = await webviews.list();
        return { pages, screen, simulated: opts.mock, message: pages.length ? 'Choose the page to inspect. No page is selected automatically.' : 'No inspectable WebView page is exposed. Open the app page and check WebView debugging availability. Native inspection and explicit coordinates remain available.' };
      }));
      if (req.method === 'POST' && url.pathname === '/api/webviews/inspect') {
        const body = await readBody(req);
        return json(res, 200, await withRecorder(async () => {
          const screen = await capture();
          return { ...(await webviews.inspect(body.id, state.screenId, state.raw)), screen, simulated: opts.mock };
        }));
      }
      if (req.method === 'POST' && url.pathname === '/api/webviews/step') {
        const body = await readBody(req);
        return json(res, 200, await withRecorder(async () => ({ step: await webviews.step(body, state.invalid ? undefined : state.screenId), recordOnly: true })));
      }
      return json(res, 404, { error: 'Unknown WebView inspection operation.' });
    }
    if (url.pathname.startsWith('/api/connection')) {
      if (!vortex || !connectionDevices) return json(res, 501, { error: vortexUnavailable || 'Device services unavailable.' });
      if (req.method === 'GET' && url.pathname === '/api/connection') {
        return json(res, 200, await oneAtATime(connectionStatus));
      }
      if (req.method === 'POST' && ['/api/connection/select', '/api/connection/recover', '/api/connection/connect'].includes(url.pathname)) {
        const body = await readBody(req);
        return json(res, 200, await oneAtATime(async () => {
          if (opts.mock) throw Object.assign(new Error('Simulated mode cannot connect to or select physical devices. Start Vortex without --mock for hardware.'), { httpStatus: 409 });
          const old = currentSerial();
          if (old) vortex.leases.assertFree(old);
          if (url.pathname === '/api/connection/connect') {
            if (typeof body.endpoint === 'string') vortex.leases.assertFree(body.endpoint.trim());
            const connected = await connectionDevices.connect(body.endpoint);
            return { ...(await connectionStatus()), connected: connected.serial };
          }
          const serial = url.pathname.endsWith('/recover') ? old : body.serial;
          try { assertConnectionSerial(serial); } catch { throw Object.assign(new Error('Select a valid device serial first.'), { httpStatus: 400 }); }
          if (body.mobilecliDevice !== undefined && (typeof body.mobilecliDevice !== 'string' || !/^[A-Za-z0-9._:-]{0,128}$/.test(body.mobilecliDevice))) throw Object.assign(new Error('Invalid Mobilecli alias.'), { httpStatus: 400 });
          vortex.leases.assertFree(serial);
          // Even a failed recovery must discard old hit targets, without repeating any device action.
          invalidateConnectionScreen();
          const found = (await connectionDevices.list()).find(d => d.serial === serial);
          if (!found || found.state !== 'device') throw Object.assign(new Error(connectionHint(found?.state || 'missing')), { httpStatus: 409 });
          // Discovery awaits ADB; a test may have acquired either device while it was running.
          if (old) vortex.leases.assertFree(old);
          vortex.leases.assertFree(serial);
          await liveNetwork?.stop().catch(() => {}); // the old phone may be gone
          opts.serial = serial;
          if (body.mobilecliDevice !== undefined) opts.mobilecliDevice = body.mobilecliDevice;
          else if (old !== serial) opts.mobilecliDevice = '';
          device = undefined;
          return { ...(await connectionStatus()), refreshRequired: true };
        }));
      }
      return json(res, 404, { error: 'Unknown device connection operation.' });
    }
    if (agent && await agent.handle(req, res, url, json, readBody)) return;
    // One connection to the app's requests per phone: a test run brings its own.
    if (req.method === 'POST' && ['/api/runs', '/api/bench'].includes(url.pathname)) await stopFakeAnswers();
    if (vortex) {
      if (await vortex.handle(req, res, url, json, readBody, recorderContext)) return;
    } else if (/^\/api\/(automation|devices|tests|runs|reports|bench|project|mobilewright|visual)\b/.test(url.pathname)) {
      return json(res, 501, { error: vortexUnavailable, code: 'UNAVAILABLE' });
    }
    // A recorder action must not drive the phone while a test run owns it.
    if (['/api/screen','/api/action','/api/preview','/api/locators/suggest'].includes(url.pathname) && vortex) {
      try {
        await afterAi(currentSerial());
        vortex.assertDeviceFree(currentSerial());
      } catch (e) {
        return json(res, e.httpStatus || 409, { error: e.message, code: e.code || 'DEVICE_BUSY' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      return res.end(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8').replace('<meta name="vortex-window" content="">', `<meta name="vortex-window" content="${agent?.windowToken ?? ''}">`));
    }
    if (req.method === 'GET' && ['/webview-panel.js', '/scenario-editor.js', '/logic-tools.js', '/step-text.js', '/network-tools.js', '/network-panel.js', '/next-step.js', '/input-controls.js', '/ai-panel.js'].includes(url.pathname)) {
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(ROOT, 'public', path.basename(url.pathname))));
    }
    if (req.method === 'GET' && url.pathname === '/recording-tools.js') {
      res.writeHead(200,{'Content-Type':MIME['.js'],'Cache-Control':'no-store'});
      return res.end(fs.readFileSync(path.join(ROOT,'public','recording-tools.js')));
    }
    if (req.method === 'GET' && url.pathname === '/launch-values.js') {
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(ROOT, 'public', 'launch-values.js')));
    }
    if(req.method==='GET'&&url.pathname==='/adb-tools.js'){
      res.writeHead(200,{'Content-Type':MIME['.js'],'Cache-Control':'no-store'});
      return res.end(fs.readFileSync(path.join(ROOT,'public','adb-tools.js')));
    }
    if (req.method === 'GET' && url.pathname === '/api/draft') return json(res,200,await draftLock(async()=>drafts.read()));
    if (req.method === 'POST' && url.pathname === '/api/draft') {
      const body=await readBody(req);
      return json(res,200,await draftLock(async()=>drafts.write(body.data??null,body.revision)));
    }
    if (req.method === 'GET' && url.pathname === '/api/setup') {
      const r = await runChecks({ outDir: opts.outDir, mock: opts.mock });
      return json(res, 200, { ...r, mock: opts.mock });
    }
    if (req.method === 'GET' && url.pathname === '/api/config') {
      return json(res, 200, { version:VERSION, features:{quickType:true,adbShortcuts:true,fastPreview:true,deviceConnection:true,webviewDom:true,webviewLive:true}, pkg: opts.pkg, mock: opts.mock, outDir: opts.outDir, treeSource: opts.treeSource, engine: 'mobilewright', services: vortex ? 'available' : vortexUnavailable });
    }
    if (req.method === 'POST' && url.pathname === '/api/config') {
      const b = await readBody(req);
      if (b.pkg) {
        const pkg=String(b.pkg).trim();assertPackage(pkg);
        if(pkg!==opts.pkg){if(liveNetwork)await oneAtATime(()=>liveNetwork.stop());opts.pkg=pkg;state={...state,nodes:[],raw:[],invalid:true,screenId:randomUUID()};}
      }
      return json(res, 200, { pkg: opts.pkg });
    }
    if (req.method === 'POST' && url.pathname === '/api/record/stop') {
      await oneAtATime(async () => {});
      return json(res, 200, { stopped: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/screen') return json(res, 200, await withRecorder(() => capture()));
    if(req.method==='POST'&&url.pathname==='/api/preview')return json(res,200,await withRecorder(async()=>previewCapture(await getDevice())));
    if (req.method === 'POST' && url.pathname === '/api/action') {
      const body = await readBody(req);
      return json(res, 200, await withRecorder(() => action(body)));
    }
    if (url.pathname === '/api/network') {
      if (!liveNetwork) return json(res, 501, { error: vortexUnavailable });
      if (req.method === 'GET') return json(res, 200, liveNetwork.status());
      const body = await readBody(req);
      const run = { add: () => liveNetwork.add(opts.pkg, body.rule), watch: () => liveNetwork.watch(opts.pkg, body.on === true), resume: () => liveNetwork.resume(opts.pkg), reset: () => liveNetwork.reset() };
      if (req.method !== 'POST' || !Object.hasOwn(run, body.action)) return json(res, 400, { error: 'Unknown network operation.' });
      return json(res, 200, await withRecorder(run[body.action]));
    }
    if (req.method === 'POST' && url.pathname === '/api/locators/suggest') {
      const body = await readBody(req);
      if (!locatorAi) return json(res, 501, { error: vortexUnavailable });
      if (locatorSearch) return json(res, 409, { error: 'Vortex is already looking for a locator. Wait for it, or cancel it.' });
      const search = (locatorSearch = new AbortController());
      res.on('close', () => search.abort()); // the page was closed or reloaded
      try { return json(res, 200, await suggestLocator(body, search.signal)); } finally { locatorSearch = null; }
    }
    if (req.method === 'POST' && url.pathname === '/api/locators/cancel') {
      locatorSearch?.abort();
      return json(res, 200, {});
    }
    if (req.method === 'POST' && url.pathname === '/api/generate') {
      const b = await readBody(req);
      if (b.scenarios !== undefined || b.steps?.some(step => step.scenarioKey)) return json(res, 400, { error: 'Scenarios require Plain or POM project output.' });
      return json(res, 200, { code: generate(b.steps || [], { name: b.name || 'recorded flow', bundleId: b.pkg || opts.pkg, size: state.size, launchValues: b.launchValues }) });
    }
    if (req.method === 'POST' && url.pathname === '/api/debug') {
      // Saves exactly what the phone exposes right now (full tree + screenshot) so element problems can be diagnosed.
      if (!state.raw) return json(res, 400, { error: 'no screen captured yet' });
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const d = path.join(opts.outDir, 'debug');
      fs.mkdirSync(d, { recursive: true });
      const treeFile = path.join(d, `snapshot-${stamp}.json`);
      fs.writeFileSync(treeFile, JSON.stringify(toNested(state.raw), null, 2), 'utf8');
      fs.writeFileSync(path.join(d, `snapshot-${stamp}.png`), state.shot);
      return json(res, 200, { file: treeFile });
    }
    if (req.method === 'POST' && url.pathname === '/api/save') {
      const b = await readBody(req);
      const base = safeName(b.name);
      fs.mkdirSync(path.join(opts.outDir, 'assets'), { recursive: true });
      const file = path.join(opts.outDir, `${base}.spec.ts`);
      const creating = b.createOnly === true;
      let descriptor;
      if (creating) {
        try { descriptor = fs.openSync(file, 'wx'); }
        catch (error) {
          if (error.code === 'EEXIST') return json(res, 409, { code: 'FILE_EXISTS', error: `${base}.spec.ts already exists. Choose another test name.` });
          throw error;
        }
      }
      try {
        for (const a of b.assets || []) {
          const m = /^data:image\/png;base64,(.+)$/.exec(a.dataUrl || '');
          if (!m) continue;
          const asset = path.join(opts.outDir, 'assets', path.basename(a.name));
          const bytes = Buffer.from(m[1], 'base64');
          try { fs.writeFileSync(asset, bytes, { flag: creating ? 'wx' : 'w' }); }
          catch (error) {
            if (error.code !== 'EEXIST') throw error;
            if (!fs.readFileSync(asset).equals(bytes)) throw Object.assign(new Error(`An image named ${path.basename(asset)} already exists. Record the image again.`), { httpStatus: 409 });
          }
        }
        fs.writeFileSync(descriptor ?? file, b.code, 'utf8');
      } catch (error) {
        if (descriptor !== undefined) {
          fs.closeSync(descriptor);
          fs.unlinkSync(file);
        }
        throw error;
      }
      if (descriptor !== undefined) fs.closeSync(descriptor);
      return json(res, 200, { file });
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    log('error:', e.message);
    json(res, e.httpStatus || 500, { error: e.message, code: e.code });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    log(`recorder is already running at http://127.0.0.1:${opts.port}. Open that existing Vortex window, or stop its recorder process before starting another.`);
  } else {
    log(`could not start the recorder on 127.0.0.1:${opts.port}:`, e.message);
  }
  // A duplicate process must leave the running recorder and its work alone.
  process.exit(1);
});

// Bind the UI port before recovering interrupted runs.
await new Promise((resolve) => server.listen(opts.port, '127.0.0.1', resolve));
try {
  if (!opts.mock) recorderOwner = await acquireRecorderOwner();
  // Mock instances may coexist, but no two instances may recover the same state.
  fs.mkdirSync(opts.stateDir, { recursive: true });
  const stateKey = fs.realpathSync(opts.stateDir);
  const normalized = process.platform === 'win32' ? stateKey.toLowerCase() : stateKey;
  const statePort = 20000 + createHash('sha256').update(normalized).digest().readUInt32BE(0) % 20000;
  stateOwner = await acquireRecorderOwner(statePort);
} catch (e) {
  log(e.message);
  server.close();
  process.exit(1);
}
await initialize();
ready = true;
{
  const url = `http://localhost:${opts.port}`;
  log(`recorder running at ${url}  (${opts.mock ? 'MOCK device' : 'real device'}, package ${opts.pkg})`);
  log(`saved specs go to ${opts.outDir}`);
  if (!opts.noOpen && process.platform === 'win32') exec(`start "" ${url}`);
}

if (opts.startedByAi) {
  const startedAt = Date.now();
  setInterval(() => { if (Date.now() - startedAt > 60_000 && agent?.idle()) void shutdown('Nobody uses this Vortex any more:'); }, 15_000).unref();
}

// Stop only work owned by this recorder on exit.
let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${sig} received, shutting down`);
  locatorSearch?.abort();
  try {
    await agent?.close();
    if (mockWebHost) await mockWebHost.close();
    await liveNetwork?.stop().catch(() => {});
    if (liveWebviewRpc) await liveWebviewRpc.close();
    const r = vortex && (await vortex.shutdown());
    if (r) for (const st of r.steps) log('[server]', `${st.ok ? 'ok ' : 'FAIL'} ${st.step}: ${st.detail}`);
  } catch (e) {
    log('[server] shutdown error:', e.message);
  }
  server.close();
  recorderOwner?.close();
  stateOwner?.close();
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try {
    process.on(sig, () => void shutdown(sig));
  } catch {
    /* signal not supported on this platform */
  }
}
