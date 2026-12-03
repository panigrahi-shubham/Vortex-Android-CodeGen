// Edit bindings and rows together. Apply only after the project API validates the complete recording.
export function setupScenarioEditor({ getSteps, getRows, preview, apply }) {
  const $ = id => document.getElementById(id);
  const dialog = $('scenarioDialog');
  const bindings = $('scenarioBindings');
  const data = $('scenarioRows');
  const error = $('scenarioError');
  const eligible = step => ['type', 'type_focused'].includes(step.type) ||
    (step.type === 'assert' && ['text', 'contains', 'count'].includes(step.args?.assertion));
  let original;
  let session = 0;

  function editedSteps() {
    if (JSON.stringify(getSteps()) !== original) throw Error('The recording changed. Reopen the scenario editor.');
    const steps = getSteps().map(({scenarioKey, ...step}) => step);
    for (const input of bindings.querySelectorAll('input')) {
      const key = input.value.trim();
      if (key) steps[Number(input.dataset.index)].scenarioKey = key;
    }
    return steps;
  }

  $('btnScenarios').onclick = () => {
    session++;
    $('scenarioApply').disabled = false;
    original = JSON.stringify(getSteps());
    bindings.replaceChildren();
    getSteps().forEach((step, index) => {
      if (!eligible(step)) return;
      const label = document.createElement('label');
      label.className = 'row';
      const name = document.createElement('span');
      name.textContent = (index + 1) + '. ' + (step.title || step.type) + ' · ' +
        (step.secretEnv ? 'environment reference' : step.type === 'assert' ? 'expected ' + step.args.assertion : 'input');
      const input = document.createElement('input');
      input.dataset.index = index;
      input.value = step.scenarioKey || '';
      input.placeholder = 'Column name';
      label.append(name, input);
      bindings.append(label);
    });
    if (!bindings.childElementCount) bindings.textContent = 'Record an input or a text or count assertion to bind a column.';
    data.value = JSON.stringify(getRows() || [], null, 2);
    error.textContent = '';
    dialog.showModal();
  };

  $('scenarioAdd').onclick = () => {
    try {
      const values = Object.create(null);
      for (const step of editedSteps()) {
        if (!step.scenarioKey) continue;
        values[step.scenarioKey] = step.secretEnv ? {env: step.secretEnv}
          : step.type === 'assert' ? (step.args.assertion === 'count' ? Number(step.args.expected) : String(step.args.expected ?? ''))
          : String(step.args?.text ?? '');
      }
      if (!Object.keys(values).length) throw Error('Name a column beside a step first.');
      const rows = JSON.parse(data.value || '[]');
      if (!Array.isArray(rows)) throw Error('Enter a JSON array of named rows.');
      rows.push({ name: 'Case ' + (rows.length + 1), values });
      data.value = JSON.stringify(rows, null, 2);
      error.textContent = '';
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
        throw Error('The scenario data changed during validation. Apply the current changes again.');
      }
      if (!result.ok) throw Error(result.data.error || 'Invalid scenario data.');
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
