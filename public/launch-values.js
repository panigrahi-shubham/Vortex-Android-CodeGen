// Values handed to the app when it starts, such as env=staging. The app reads them as string extras of its start intent.
// Shared by the recorder page, the phone connection and the test generator.
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;

/** Checks a { name: value } object and returns a clean copy, or undefined when there is nothing to pass. */
export function checkLaunchValues(values) {
  if (values === undefined || values === null) return undefined;
  const bad = (message) => { throw Object.assign(new Error(message), { httpStatus: 400, code: 'BAD_LAUNCH_VALUES' }); };
  if (typeof values !== 'object' || Array.isArray(values)) bad('Launch values must be names with values, such as env=staging.');
  const list = Object.entries(values);
  if (list.length > 50) bad('Use at most 50 launch values.');
  for (const [name, value] of list) {
    if (!NAME.test(name)) bad(`"${name}" cannot be the name of a launch value. Start with a letter, then use letters, digits, dots, - or _.`);
    if (typeof value !== 'string' || !value) bad(`Give the launch value "${name}" a value.`);
    if (value.length > 1000 || /[\x00-\x1f\x7f]/.test(value)) bad(`The launch value "${name}" must be one line of at most 1000 characters.`);
  }
  return list.length ? Object.fromEntries(list) : undefined;
}

/** Reads one name=value per line. Empty lines are skipped. */
export function parseLaunchValues(text) {
  const values = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    if (at < 0) throw new Error(`Write "${line.trim()}" as name=value.`);
    const name = line.slice(0, at).trim();
    if (values.has(name)) throw new Error(`"${name}" is listed twice.`);
    values.set(name, line.slice(at + 1).trim());
  }
  return checkLaunchValues(Object.fromEntries(values));
}

export const formatLaunchValues = (values) => Object.entries(values || {}).map(([name, value]) => `${name}=${value}`).join('\n');
