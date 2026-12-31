// "Fake server answer" window and the banner that shows while the app on the phone gets fake answers.
import { addressText, answerText, checkNetwork, isJson } from '/network-tools.js';

const LONG = 'Connecting to the app. The first time this can take a minute...';

export function setupNetworkPanel({ $, esc, api, call, toast, isBusy, setBusy, addStep, saveStep, fakedBefore }) {
  const form = $('#netForm'), field = form.elements;
  let status = { state: 'off', rules: [], seen: [], watching: false, problem: null };
  let editing = null; // the step being edited, or null for a new one
  let timer;

  function show(next) {
    status = next;
    const on = status.state !== 'off';
    $('#netBanner').style.display = on ? 'flex' : 'none';
    $('#netBanner').classList.toggle('err', status.state === 'waiting' || !!status.problem);
    const rules = status.rules.map((r) => `${addressText(r)}: ${answerText(r)}`).join('; ');
    const count = status.seen.reduce((n, r) => n + r.count, 0);
    $('#netText').textContent = [
      rules ? `The app on the phone gets fake server answers. ${rules}.` : `Vortex is listing what the app asks its server (${count} so far). Use the app, then choose a request.`,
      status.problem ?? (status.state === 'waiting' ? 'Not connected to the app now.' : ''),
    ].filter(Boolean).join(' ');
    $('#netAgain').hidden = status.state !== 'waiting';
    $('#netPick').hidden = !status.watching;
    $('#netReset').hidden = !status.rules.length && !fakedBefore();
    $('#netStop').hidden = !status.watching || !!status.rules.length;
    if ($('#netDlg').open) renderSeen();
    clearTimeout(timer);
    if (on) timer = setTimeout(load, 3000);
  }
  async function load() {
    const r = await call('/api/network');
    if (r.ok) show(r.data);
    else { clearTimeout(timer); if (status.state !== 'off') timer = setTimeout(load, 5000); }
  }

  function renderSeen() {
    const list = $('#netSeen');
    const html = status.seen.map((r, i) => `<button type="button" data-seen="${i}"><b>${esc(r.method)}</b> ${esc(r.address)}${r.count > 1 ? ` <small>${r.count} times</small>` : ''}</button>`).join('');
    if (list.innerHTML !== html) list.innerHTML = html;
    $('#netWatch').hidden = status.watching;
    $('#netWatching').hidden = !status.watching;
    $('#netWatching').textContent = status.seen.length ? 'Choose one, or close this window and use the app to see more.' : 'Close this window and use the app. Then open it again: the requests are listed here.';
  }
  function sync() {
    const answer = field.answer.value;
    for (const part of form.querySelectorAll('[data-for]')) part.hidden = part.dataset.for !== answer;
    const body = field.body.value;
    $('#netJson').textContent = !body.trim() ? 'Empty: the app gets an answer without content.' : isJson(body) ? 'Valid JSON.' : 'This is not valid JSON. The app gets it as plain text.';
  }
  function read() {
    const answer = field.answer.value;
    return checkNetwork({ answer, address: field.address.value, status: answer === 'error' ? field.errorStatus.value : field.replyStatus.value, body: field.body.value, seconds: field.seconds.value, once: field.once.checked });
  }
  function open(step = null) {
    editing = step;
    const a = step?.args ?? { answer: 'offline' };
    field.answer.value = a.answer; field.address.value = a.address ?? '';
    field.errorStatus.value = a.answer === 'error' ? a.status : 500; field.replyStatus.value = a.answer === 'reply' ? a.status : 200;
    field.body.value = a.body ?? ''; field.seconds.value = a.seconds ?? 5; field.once.checked = !!a.once;
    $('#netUse').hidden = !!step; $('#netAdd').textContent = step ? 'Save the step' : 'Add the step only';
    $('#netAdd').classList.toggle('primary', !!step);
    $('#netError').textContent = '';
    sync(); renderSeen();
    $('#netDlg').showModal();
    void load();
  }

  /** Talks to the phone. The window stays open and says why when it does not work. */
  async function onPhone(body, message = LONG) {
    if (isBusy()) { $('#netError').textContent = 'Wait until the phone is ready, then try again.'; return false; }
    setBusy(true, message);
    $('#netError').textContent = ''; $('#netWait').textContent = message;
    const buttons = [...$('#netDlg').querySelectorAll('button:not([data-close])'), ...$('#netBanner').querySelectorAll('button')];
    for (const b of buttons) b.disabled = true;
    try { show(await api('/api/network', body)); return true; }
    catch (error) { if ($('#netDlg').open) $('#netError').textContent = error.message; else toast(error.message, true); return false; }
    finally { for (const b of buttons) b.disabled = false; $('#netWait').textContent = ''; setBusy(false); }
  }

  form.onchange = form.oninput = () => { $('#netError').textContent = ''; sync(); };
  form.onsubmit = async (event) => {
    event.preventDefault();
    let args;
    try { args = read(); } catch (error) { $('#netError').textContent = error.message; return; }
    if (editing) { saveStep(editing, args); $('#netDlg').close(); return toast('Step saved. The app on the phone keeps the answers it had.'); }
    if (event.submitter?.value === 'use' && !await onPhone({ action: 'add', rule: args })) return;
    addStep({ type: 'network', title: '', args });
    $('#netDlg').close();
    if (event.submitter?.value === 'use') { show(status); toast('The app gets this answer from now on. Use the app and record what it shows.'); }
  };
  $('#netSeen').onclick = (e) => { const b = e.target.closest('[data-seen]'); if (b) field.address.value = status.seen[Number(b.dataset.seen)].address; };
  $('#netWatch').onclick = () => onPhone({ action: 'watch', on: true });
  $('#netStop').onclick = () => onPhone({ action: 'watch', on: false }, 'Stopping...');
  $('#netAgain').onclick = () => onPhone({ action: 'resume' });
  $('#netPick').onclick = () => open();

  async function reset() {
    if (status.state !== 'off' && !await onPhone({ action: 'reset' }, 'Going back to the real server...')) return;
    if (fakedBefore()) addStep({ type: 'network_reset', title: '', args: {} });
    show(status);
  }
  $('#netReset').onclick = reset;
  void load();
  return { open, reset, refresh: load };
}
