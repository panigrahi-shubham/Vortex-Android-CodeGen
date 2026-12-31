// "Fake server answer" steps: what the app gets back when it asks its server for something.
// Shared by the recorder page, the live phone connection and the test generator.

export const NETWORK_ANSWERS = ['offline', 'error', 'reply', 'slow'];
export const MAX_BODY = 100_000;

/** Checks the settings of a network step and returns a clean copy. Fields that the chosen answer does not use are left out. */
export function checkNetwork(args) {
  const bad = (message) => { throw Object.assign(new Error(message), { httpStatus: 400, code: 'BAD_NETWORK_STEP' }); };
  const a = args && typeof args === 'object' ? args : {};
  const whole = (value, min, max, what) => { const n = Number(value); if (!Number.isInteger(n) || n < min || n > max) bad(`${what} must be a whole number from ${min} to ${max}.`); return n; };
  if (!NETWORK_ANSWERS.includes(a.answer)) bad('Choose what the app gets back: no internet, a server error, your own answer or a slow answer.');
  const address = String(a.address ?? '').trim();
  if (address.length > 500 || /[\s\x00-\x1f\x7f]/.test(address)) bad('The address must be one part of a web address without spaces, such as /api/orders.');
  const out = { answer: a.answer, address };
  if (a.answer === 'error') out.status = whole(a.status ?? 500, 400, 599, 'The error number');
  if (a.answer === 'reply') {
    out.status = whole(a.status ?? 200, 200, 599, 'The status number');
    out.body = String(a.body ?? '');
    if (out.body.length > MAX_BODY) bad(`The answer can have up to ${MAX_BODY.toLocaleString('en')} characters.`);
  }
  if (a.answer === 'slow') out.seconds = whole(a.seconds ?? 5, 1, 30, 'The delay in seconds');
  if (a.once === true) out.once = true;
  return out;
}

/** An empty address stands for every request. */
export const matchesAddress = (address, url) => !address || String(url).includes(address);

export const isJson = (text) => { try { JSON.parse(text); return true; } catch { return false; } };
export const contentTypeOf = (body) => (isJson(body) ? 'application/json' : 'text/plain');

/** "no internet", "server error 500" ... */
export function answerText(args = {}) {
  const what = { offline: 'no internet', error: `server error ${args.status ?? 500}`, reply: `your answer (status ${args.status ?? 200})`, slow: `the real answer, ${args.seconds ?? 5} s late` }[args.answer] ?? '';
  return what + (args.once ? ', first time only' : '');
}
export const addressText = (args = {}) => args.address || 'all requests';
