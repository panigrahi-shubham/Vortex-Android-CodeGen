// The strip at the top of the recorder that shows which AI is connected (Claude Code, Codex, Gemini CLI, ...).
// The person allows or refuses risky actions here, records a flow for the AI, and can take the phone back.

const WHAT = { pay: 'It could pay for something', call: 'It could start a call', message: 'It could send a message', delete: 'It could delete or remove something', post: 'It could post or submit something', unknown: 'Vortex cannot tell what it does', command: 'It runs a phone command', memory: 'Vortex will remember this' };

export function setupAiPanel(app) {
  const panel = document.querySelector('#aiPanel');
  const token = document.querySelector('meta[name="vortex-window"]')?.content;
  if (!panel || !token) return;
  const { esc } = app;
  let view = null, drawn = '', failures = 0, sending = false;
  /** The recording this page works on: 'ask' until the person decides about older steps, then 'on'. */
  let mine = { id: null, state: null };
  let handedOver = null; // signature of the steps the AI already has
  let asked = new Set();
  let acted = null; // actions of the AI that this page knows about
  let used = false; // it acted, and this page has not yet compared its picture
  let old = false; // the picture is from before the last action
  const title = document.title;

  async function post(op, body = {}) {
    const held = app.screen();
    const r = await fetch('/api/agent/window/' + op, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Vortex-Window': token }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || r.statusText), { status: r.status });
    return { ...data, held };
  }

  function begin(clear) {
    if (!app.idle()) return app.toast('Wait for the current operation to finish.');
    if (clear) app.clear(view.recording.name);
    mine = { id: view.recording.id, state: 'on' };
    app.show(view.recording.app);
  }

  async function handOver() {
    if (sending || !app.idle()) return;
    sending = true;
    try {
      const signature = app.signature();
      view = await post('recorded', { id: mine.id, ...app.recorded() });
      handedOver = signature;
      mine = { id: null, state: null };
      app.toast('The AI has your steps now. They also stay here: press Save to keep them as a test.');
    } finally { sending = false; }
  }

  function update(next) {
    view = next;
    // The AI used this phone. The person must see the screen as it is now before they allow something on it.
    if (acted !== null && view.acted > acted) used = true;
    acted = view.acted;
    // Only a picture that did not change while Vortex was asked can be compared. A refreshed one is not old.
    if (app.idle() && view.held && view.held === app.screen()) {
      const current = view.held === view.screen;
      if (current) old = false;
      else if (used) { old = true; app.old(); }
      used = false;
    }
    if (old && view.approvals.length && app.idle()) { old = false; app.show(); }
    const rec = view.recording;
    if (!rec) mine = { id: null, state: null };
    else if (mine.id !== rec.id) {
      if (!app.restoring() && (app.safeToClear() || app.steps() && handedOver === app.signature())) { if (app.idle()) begin(true); }
      else mine = { id: rec.id, state: 'ask' };
    }
    if (rec && mine.state === 'on' && rec.status === 'stopping') handOver().catch((e) => app.toast(e.message, true));
    draw();
  }

  function draw() {
    const rows = [];
    for (const a of view.approvals) rows.push(`<div class="airow ask" role="alert"><div><p><b>${esc(a.client)} wants to: ${esc(a.what)}</b></p><p>${esc(WHAT[a.kind] || 'It needs your approval')} (${esc(a.because)}). App: ${esc(a.app || '?')}, phone: ${esc(a.serial)}.</p>${a.why ? `<small>The AI says: ${esc(a.why)}</small>` : ''}</div><button data-ai="allow" data-id="${esc(a.id)}">Allow once</button><button data-ai="refuse" data-id="${esc(a.id)}" class="primary">Don't allow</button></div>`);
    const rec = view.recording;
    if (rec) {
      const buttons = mine.state === 'on' ? '<button data-ai="done" class="primary">Done</button><button data-ai="cancel">Cancel</button>'
        : mine.state === 'ask' ? (app.restoring() ? '<button data-ai="cancel">Cancel</button>' : '<button data-ai="new" class="primary">Start with an empty list</button><button data-ai="keep">Continue after my steps</button><button data-ai="cancel">Cancel</button>') : '';
      const text = mine.state === 'on' ? 'Do the steps on the phone picture below. Touching the phone itself is not recorded. Press Done when you have finished.'
        : mine.state === 'ask' ? (app.restoring() ? 'First choose above: restore or discard the steps from last time.' : 'This window has steps that are not saved. What should happen with them?') : 'Preparing...';
      rows.push(`<div class="airow rec" role="status"><div><p><b>Recording "${esc(rec.name)}" for ${esc(rec.client)}</b></p><p>${text}</p></div>${buttons}</div>`);
    }
    for (const s of view.sessions) {
      const shown = s.app && view.showUnreadable.includes(s.app);
      rows.push(`<div class="airow"><div><p><b>${esc(s.client)}</b> is connected${s.serial ? ` and uses ${esc(s.app)} on ${esc(s.serial)}` : ', without a phone'}.</p>${s.app ? `<label><input type="checkbox" data-ai="show" data-app="${esc(s.app)}"${shown ? ' checked' : ''}> Show web pages that Vortex cannot read to the AI <small>(private data on them would be visible)</small></label>` : ''}</div>${s.serial ? `<button data-ai="release" data-id="${esc(s.id)}">Take the phone back</button>` : ''}</div>`);
    }
    const words = { offline: 'offline', slow_network: 'slow network', background: 'app in the background', app_closed: 'app closed', locked: 'locked', dark_mode: 'dark mode', large_font: 'large font' };
    for (const c of view.conditions) rows.push(`<div class="airow"><div><p><b>${esc(c.serial)}</b> was changed for a check: ${esc(c.active.map((x) => words[x] || x).join(', '))}.</p></div><button data-ai="normal" data-serial="${esc(c.serial)}">Bring the phone back to normal</button></div>`);
    const html = rows.join('');
    if (html !== drawn) { panel.innerHTML = drawn = html; panel.hidden = !html; }
    const open = view.approvals.map((a) => a.id);
    document.title = open.length ? `(${open.length}) Your approval is needed - Vortex` : title;
    if (open.some((id) => !asked.has(id))) panel.scrollIntoView({ block: 'nearest' });
    asked = new Set(open);
  }

  panel.addEventListener('click', async (event) => {
    const b = event.target.closest('button[data-ai]');
    if (!b) return;
    b.disabled = true;
    try {
      const op = b.dataset.ai;
      if (op === 'allow' || op === 'refuse') update(await post('decide', { id: b.dataset.id, allow: op === 'allow' }));
      else if (op === 'new' || op === 'keep') { begin(op === 'new'); draw(); }
      else if (op === 'done') { if (!app.steps()) app.toast('There are no steps yet.'); else { await handOver(); draw(); } }
      else if (op === 'cancel') update(await post('cancel-recording'));
      else if (op === 'normal') update(await post('normal', { serial: b.dataset.serial }));
      else if (op === 'release') update(await post('release', { id: b.dataset.id }));
    } catch (e) { app.toast(e.message, true); } finally { b.disabled = false; }
  });
  panel.addEventListener('change', async (event) => {
    if (event.target.dataset.ai !== 'show') return;
    try { update(await post('show-unreadable', { app: event.target.dataset.app, show: event.target.checked })); } catch (e) { app.toast(e.message, true); }
  });

  async function poll() {
    try { update(await post('poll', { visible: !document.hidden, steps: app.steps() })); failures = 0; }
    catch (e) {
      failures++;
      if (e.status === 403 && failures === 1) app.toast(e.message, true);
      if (failures > 2) { panel.hidden = true; drawn = ''; }
    }
    setTimeout(poll, failures > 5 ? 10_000 : 1500);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) post('poll', { visible: true, steps: app.steps() }).then(update).catch(() => {}); });
  poll();
}
