// Edit bindings and rows together. Apply only after the project API validates the complete recording.
// The JSON text is the single source of truth: the table is drawn from it and writes back to it.
export function setupScenarioEditor({ getSteps, getRows, preview, apply }) {
  const $ = id => document.getElementById(id);
  const dialog = $('scenarioDialog');
  const bindings = $('scenarioBindings');
  const data = $('scenarioRows');
  const table = $('scenarioTable');
  const error = $('scenarioError');
  const eligible = step => ['type', 'type_focused'].includes(step.type) ||
    (step.type === 'assert' && ['text', 'contains', 'count'].includes(step.args?.assertion));
  const own = (object, key) => !!object && Object.hasOwn(object, key);
  let original;
  let session = 0;

  function editedSteps() {
    if (JSON.stringify(getSteps()) !== original) throw Error('The recording changed. Close this window and open Test data again.');
    const steps = getSteps().map(({scenarioKey, ...step}) => step);
    for (const input of bindings.querySelectorAll('input')) {
      const key = input.value.trim();
      if (key) steps[Number(input.dataset.index)].scenarioKey = key;
    }
    return steps;
  }

  /** The value the recording itself uses for this step. */
  const recorded = step => step.secretEnv ? {env: step.secretEnv}
    : step.type === 'assert' ? (step.args.assertion === 'count' ? Number(step.args.expected) : String(step.args.expected ?? ''))
    : String(step.args?.text ?? '');
  /** Column name -> the first step that uses it. */
  const columns = () => {
    const found = new Map();
    for (const step of editedSteps()) if (step.scenarioKey && !found.has(step.scenarioKey)) found.set(step.scenarioKey, step);
    return found;
  };
  function readRows() {
    const rows = JSON.parse(data.value.trim() || '[]');
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || !row.values || typeof row.values !== 'object')) throw Error('Each row needs a name and values.');
    return rows;
  }
  function writeRows(rows, redraw = true) {
    data.value = JSON.stringify(rows, null, 2);
    error.textContent = '';
    if (redraw) draw();
  }
  const make = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };

  function draw() {
    table.replaceChildren();
    let rows, cols;
    try { rows = readRows(); cols = columns(); } catch { table.append(make('p', { className: 'warn', textContent: 'The rows cannot be shown as a table. Correct them under Edit as JSON.' })); return; }
    $('scenarioAdd').disabled = !cols.size;
    if (!cols.size) { table.append(make('p', { className: 'mut', textContent: bindings.querySelector('input') ? 'Choose at least one value above first.' : '' })); return; }
    if (!rows.length) { table.append(make('p', { className: 'mut', textContent: 'No rows yet. Add a row starts with the recorded values.' })); return; }
    const head = make('tr', {}, make('th', { textContent: 'Test name' }), ...[...cols.keys()].map(key => make('th', { textContent: key })), make('th'));
    const body = rows.map((row, r) => make('tr', {},
      make('td', {}, cell(`Test name, row ${r + 1}`, row.name ?? '', value => { rows[r].name = value; writeRows(rows, false); }, 'text', 'name', r)),
      ...[...cols].map(([key, step]) => {
        const value = own(row.values, key) ? row.values[key] : undefined;
        const count = step.type === 'assert' && step.args.assertion === 'count';
        const input = cell(`${key}, row ${r + 1}`, step.secretEnv ? value?.env ?? '' : value ?? '',
          text => { rows[r].values[key] = step.secretEnv ? {env: text.trim()} : count && text !== '' ? Number(text) : text; writeRows(rows, false); }, count ? 'number' : 'text', key, r);
        if (count) input.min = 0;
        if (step.secretEnv) { input.title = 'The name of the environment variable that holds the secret value'; input.placeholder = 'VARIABLE_NAME'; }
        return make('td', {}, input);
      }),
      make('td', {}, make('button', { type: 'button', textContent: 'Remove', ariaLabel: `Remove row ${r + 1}`, onclick: () => { rows.splice(r, 1); writeRows(rows); $('scenarioAdd').focus(); } }))));
    table.append(make('table', { className: 'data' }, make('thead', {}, head), make('tbody', {}, ...body)));
  }
  function cell(label, value, set, type, column, row) {
    const input = make('input', { type, value: String(value), ariaLabel: label, oninput: () => set(input.value) });
    input.dataset.cell = `${row}:${column}`;
    return input;
  }

  // Naming, renaming or clearing a column carries the rows along.
  function columnChanged(input) {
    const before = input.dataset.was, key = input.value.trim();
    input.dataset.was = key;
    if (before !== key) try {
      const used = columns(), rows = readRows();
      for (const row of rows) {
        const kept = own(row.values, before) ? row.values[before] : undefined;
        if (before && !used.has(before)) delete row.values[before];
        if (key && !own(row.values, key)) row.values[key] = kept ?? recorded(used.get(key));
      }
      writeRows(rows, false);
    } catch (e) { error.textContent = e.message; }
    draw();
  }
  /** "Home Search Query" -> homeSearchQuery, not used by another step. */
  function suggestName(step) {
    const words = String(step.title || 'value').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ').slice(0, 3);
    let name = words.map((w, i) => i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()).join('');
    if (step.type === 'assert') name = 'expected' + (name ? name[0].toUpperCase() + name.slice(1) : '');
    if (!/^[A-Za-z]/.test(name)) name = 'value' + name;
    const taken = new Set([...bindings.querySelectorAll('input')].map(i => i.value.trim()));
    let unique = name;
    for (let n = 2; taken.has(unique); n++) unique = name + n;
    return unique;
  }

  $('btnScenarios').onclick = () => {
    session++;
    $('scenarioApply').disabled = false;
    original = JSON.stringify(getSteps());
    bindings.replaceChildren();
    getSteps().forEach((step, index) => {
      if (!eligible(step)) return;
      const shown = step.secretEnv ? 'a secret value' : step.type === 'assert' ? `expects “${step.args.expected ?? ''}”` : `types “${step.args?.text ?? ''}”`;
      const input = make('input', { value: step.scenarioKey || '', placeholder: 'Same in every row' });
      input.dataset.index = index;
      input.dataset.was = input.value;
      const pick = make('button', { type: 'button', textContent: 'Change per row', hidden: !!input.value, ariaLabel: `Change the value of step ${index + 1} per row`, onclick: () => { input.value = suggestName(step); sync(); columnChanged(input); input.focus(); input.select(); } });
      const sync = () => { pick.hidden = !!input.value.trim(); $('scenarioAdd').disabled = ![...bindings.querySelectorAll('input')].some(i => i.value.trim()); };
      input.oninput = sync;
      input.onchange = () => columnChanged(input);
      bindings.append(make('label', { className: 'bind' }, make('span', { textContent: `${index + 1}. ${step.title || step.type} · ${shown}` }), input, pick));
    });
    if (!bindings.childElementCount) bindings.textContent = 'This test has no value to change yet. Record a step that types text, or a check on a text or a number.';
    data.value = JSON.stringify(getRows() || [], null, 2);
    $('scenarioRemove').hidden = !getRows();
    error.textContent = '';
    draw();
    dialog.showModal();
  };
  data.addEventListener('input', () => { error.textContent = ''; draw(); });

  $('scenarioAdd').onclick = () => {
    try {
      const values = Object.create(null);
      for (const [key, step] of columns()) values[key] = recorded(step);
      if (!Object.keys(values).length) throw Error('Name a column beside a step first.');
      const rows = readRows(), names = new Set(rows.map(row => row.name));
      let n = rows.length + 1;
      while (names.has('Case ' + n)) n++;
      rows.push({ name: 'Case ' + n, values });
      writeRows(rows);
      const added = table.querySelector(`[data-cell="${rows.length - 1}:name"]`);
      added?.focus(); added?.select();
    } catch (e) { error.textContent = e.message; }
  };

  $('scenarioApply').onclick = async () => {
    const button = $('scenarioApply');
    const activeSession = session;
    button.disabled = true;
    try {
      const steps = editedSteps();
      const contents = data.value;
      const rows = JSON.parse(contents);
      const result = await preview(steps, rows);
      if (!dialog.open || activeSession !== session) return;
      if (contents !== data.value || JSON.stringify(steps) !== JSON.stringify(editedSteps())) {
        throw Error('The test data changed while it was checked. Press the button again.');
      }
      if (!result.ok) throw Error(result.data.error || 'Invalid test data.');
      apply(steps, rows);
      dialog.close();
    } catch (e) { if (dialog.open && activeSession === session) error.textContent = e.message; }
    finally { if (activeSession === session) button.disabled = false; }
  };
  $('scenarioRemove').onclick = () => {
    apply(getSteps().map(({scenarioKey, ...step}) => step), undefined);
    dialog.close();
  };
}
