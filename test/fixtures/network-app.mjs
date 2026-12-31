// The server requests of the sample app, for --mock and the fake MobileWright driver. No network is used: a request
// that reaches "the real server" gets a fixed answer. It implements MobileWright's NetworkBridge interface
// (@mobilewright/protocol), so MobileWright's own device.route() and Vortex's live rules run against it.

export const PRODUCTS_URL = 'https://api.tradehub.test/api/products?page=1&token=sample-token-4711';
export const MARKET_URL = 'https://api.tradehub.test/api/market';

export function createNetworkApp({ attachError = () => null } = {}) {
  let session = null, nextId = 0;
  const answers = [];
  const paused = new Map();
  const real = (req) => ({ from: 'server', status: 200, body: JSON.stringify({ url: new URL(req.url).pathname }) });
  const settle = (id, result) => { const p = paused.get(id); if (!p) return; paused.delete(id); p.resolve(result(p.req)); };
  return {
    /** What the app got back, newest last. */
    answers,
    bridge: {
      async attach(_bundleId, callbacks) {
        const refused = attachError();
        if (refused) throw new Error(refused);
        if (session) throw new Error('a network listener is already running on device mock-device');
        const mine = session = { callbacks };
        return {
          async fulfill(id, response) { settle(id, () => ({ from: 'test', status: response.status, type: response.headers?.['content-type'] ?? null, body: response.body?.toString('utf8') ?? '' })); },
          async continue(id) { settle(id, real); },
          async abort(id, code) { settle(id, () => ({ from: 'test', error: code ?? 'failed' })); },
          async fetch() { throw new Error('not used by Vortex'); },
          async close() { if (session === mine) session = null; for (const id of [...paused.keys()]) settle(id, real); },
        };
      },
    },
    /** The app asks its server for something. Resolves with what it got back. */
    async request(url, method = 'GET') {
      const req = { id: `r${++nextId}`, url, method, headers: {}, body: null }, began = Date.now();
      const result = session
        ? await new Promise((resolve) => { paused.set(req.id, { req, resolve }); session.callbacks.onRequestPaused(req); })
        : real(req);
      const answer = { url, method, ...result, ms: Date.now() - began };
      answers.push(answer);
      return answer;
    },
    /** The app was closed: its requests end and nobody listens any more. */
    closed() {
      const old = session;
      session = null; paused.clear();
      old?.callbacks.onSessionLost(new Error('network session closed: the app exited'));
    },
  };
}
