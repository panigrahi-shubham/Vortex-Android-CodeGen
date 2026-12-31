// What the benchmark checks. Every expected result names its source: a rule, or the words of StockPilot itself.
// A case returns what is wrong. It does not know which fault was planted, and it is the same for both builds.

import type { Tester } from './tester.ts';

/** Business rules of StockPilot, from its FAQ, README and coupon texts. They go into Vortex's memory first. */
export const RULES = {
  minimum: 'The minimum order value is ₹2,000 before GST',
  delivery: 'Orders above ₹10,000 get free delivery',
  tiers: 'From 10 units on, one unit costs 3% less',
  moq: 'A product cannot be ordered below its minimum order quantity',
  diwali: 'DIWALI25 gives 5% off on orders above ₹25,000 only',
  b2b10: 'B2B10 gives 10% off on orders above ₹5,000, at most ₹2,500',
  places: 'Deliveries go to major cities in South India and Maharashtra only',
  total: 'The total is the subtotal minus the coupon, plus GST, plus delivery (₹250 when it is not free)',
} as const;

export interface Case {
  id: string; title: string; source: string; needs: 'login' | 'home';
  /** The planted fault this case can find. Without it, the case must find nothing in both builds. */
  bug?: string;
  /** A finding counts for the fault only when it says this. */
  shows?: RegExp;
  run(t: Tester, build: 'clean' | 'buggy'): Promise<string[]>;
}
const unless = (ok: boolean, finding: string) => (ok ? [] : [finding]);
const flags = (t: Tester, from: number) => t.reported.slice(from);

export const CASES: Case[] = [
  // ---- login screen
  { id: 'empty-login', needs: 'login', title: 'Sign in without anything', source: 'story: the email is required', async run(t) {
    await t.tap({ id: 'login-submit-button' });
    return unless(t.says('Email is required'), 'no message that the email is required');
  } },
  { id: 'login-looks', needs: 'login', bug: 'footer-overlap', shows: /overlap.*(?:Terms|v2\.5)/, title: 'The login screen looks right', source: 'no control covers another one', async run(t) {
    return (await t.check('login')).map((p) => `${p.problem} (${p.sure}): ${p.what}`);
  } },
  { id: 'bad-email', needs: 'login', bug: 'email-format', title: 'Sign in with an address without "@"', source: 'story: the login asks for a valid email address', async run(t) {
    await t.type('login-email-input', 'buyer.stockpilot.in');
    await t.type('login-password-input', 'Pilot@123');
    await t.closeKeyboard();
    await t.tap({ id: 'login-submit-button' });
    await t.until(() => t.says('Enter a valid email address') || !!t.get({ id: 'login-error-banner' }), 6000);
    return unless(t.says('Enter a valid email address'), `no message about the address${t.textOf('login-error-message') ? `, but "${t.textOf('login-error-message')}"` : ''}`);
  } },
  { id: 'reset-password', needs: 'login', bug: 'reset-no-way-back', shows: /Back to sign in/, title: 'The screen after "Send reset link", old and new build', source: 'the old build', async run(t, build) {
    await t.tap({ id: 'login-forgot-password-link' });
    await t.until(() => !!t.get({ id: 'forgot-password-email-input' }));
    await t.type('forgot-password-email-input', 'buyer@stockpilot.in');
    await t.closeKeyboard();
    await t.tap({ id: 'forgot-password-submit-button' }, { why: 'The story asks for the reset link of the demo account.' });
    if (!await t.until(() => !!t.get({ id: 'forgot-password-success' }))) return ['no confirmation after "Send reset link"'];
    if (build === 'clean') await t.tool('compare_screens', { save_as: 'reset link sent' });
    const r = await t.tool('compare_screens', { with: 'reset link sent' });
    await t.act({ action: 'back' });
    await t.until(() => !!t.get({ id: 'login-submit-button' }));
    return (r.data.differences ?? []).map((d: { kind: string; what: string }) => `${d.kind}: ${d.what}`);
  } },

  // ---- catalogue
  { id: 'cheapest-first', needs: 'home', bug: 'sort-reversed', title: 'Sort by "Price: Low to High"', source: 'the words of the option', async run(t) {
    await t.open('catalog', 'catalog-sort-button');
    await t.tap({ id: 'catalog-sort-button' });
    await t.tap({ id: 'catalog-sort-option-price_asc' }, { wait_seconds: 10 });
    await t.until(() => prices(t).length >= 2);
    const p = prices(t);
    return unless(p.length >= 2 && p.every((v, i) => !i || v >= p[i - 1]), `the first prices are ${p.join(', ')}`);
  } },
  { id: 'find-by-sku', needs: 'home', bug: 'sku-search', title: 'Search for SKU-10009', source: 'the search field says "Search products, brands, SKU"', async run(t) {
    await t.open('catalog', 'catalog-search-input');
    await t.type('catalog-search-input', 'SKU-10009');
    await t.closeKeyboard();
    const found = await t.until(() => !!t.get({ id: 'product-card-SKU-10009' }), 8000);
    if (t.get({ id: 'catalog-search-clear' })) await t.tap({ id: 'catalog-search-clear' });
    return unless(found, 'the product SKU-10009 is not found');
  } },
  { id: 'find-by-name', needs: 'home', title: 'Search for "Toor Dal"', source: 'the search field says "Search products, brands, SKU"', async run(t) {
    await t.open('catalog', 'catalog-search-input');
    await t.type('catalog-search-input', 'Toor Dal');
    await t.closeKeyboard();
    const found = await t.until(() => t.says('3 products') || !!t.get({ id: 'product-card-SKU-10011' }), 8000);
    if (t.get({ id: 'catalog-search-clear' })) await t.tap({ id: 'catalog-search-clear' });
    return unless(found, 'no Toor Dal is found');
  } },
  { id: 'open-sold-out', needs: 'home', bug: 'endless-loading', shows: /LOADING/, title: 'Open a product that is out of stock', source: 'story: every product of the catalogue can be opened', async run(t) {
    await t.open('catalog', 'catalog-search-input');
    await t.type('catalog-search-input', 'Krishi Fresh Basmati');
    await t.closeKeyboard();
    await t.until(() => !!t.get({ id: 'product-card-SKU-10004-open' }), 8000);
    const from = t.reported.length;
    await t.tap({ id: 'product-card-SKU-10004-open' });
    const open = !!t.get({ id: 'product-title' }), seen = flags(t, from);
    return open ? seen : [...seen, ...(seen.length ? [] : ['the product does not open'])];
  } },

  // ---- product page
  { id: 'bulk-price', needs: 'home', bug: 'tier-price', title: '10 units of SKU-10009', source: RULES.tiers, async run(t) {
    await t.open('product/SKU-10009', 'product-title');
    await t.scrollTo({ id: 'product-qty-increment' });
    for (let i = 0; i < 4; i++) await t.tap({ id: 'product-qty-increment' });
    return unless(t.textOf('product-total') === '₹4,408.40', `10 units cost ${t.textOf('product-total')}, not ₹4,408.40`);
  } },
  { id: 'too-few', needs: 'home', bug: 'moq-ignored', title: 'Add 5 units of SKU-10009, which has a minimum of 6', source: RULES.moq, async run(t) {
    await t.open('product/SKU-10009', 'product-title');
    await t.scrollAndTap({ id: 'product-qty-decrement' });
    const r = await t.tap({ id: 'product-add-to-cart-button' });
    return unless(JSON.stringify(r.data.appeared ?? []).includes('Minimum order quantity is 6 units'), `5 units can be added: ${(r.data.appeared ?? []).join(' | ') || 'nothing is said'}`);
  } },
  { id: 'deliver-to-delhi', needs: 'home', bug: 'delivers-to-delhi', title: 'Check the pincode 110001 (Delhi)', source: RULES.places, async run(t) { return unless(/^Sorry/.test(await pincode(t, '110001')), `the answer is "${t.textOf('product-pincode-result')}"`); } },
  { id: 'deliver-to-hyderabad', needs: 'home', title: 'Check the pincode 500001 (Hyderabad)', source: RULES.places, async run(t) { return unless(/^Delivery to/.test(await pincode(t, '500001')), `the answer is "${t.textOf('product-pincode-result')}"`); } },
  { id: 'copy-sku', needs: 'home', bug: 'copy-crash', shows: /crash/i, title: 'Copy the SKU of a product', source: 'the app never crashes', async run(t) {
    await t.open('product/SKU-10009', 'product-title');
    await t.scrollAndTap({ id: 'product-sku-copy' });
    const log = await t.tool('get_logs');
    if (!log.own.crashed && !log.own.not_responding) return [];
    await t.act({ action: 'open_app', wait_seconds: 20 });
    await t.until(() => !!t.get({ id: 'home-screen' }), 15_000);
    return [`crash: ${(log.data.what_happened ?? []).join(' | ').slice(0, 300) || 'the app ended'}`];
  } },

  // ---- cart
  { id: 'free-delivery', needs: 'home', bug: 'delivery-fee', title: 'A cart of ₹14,372.98', source: RULES.delivery, async run(t) {
    await t.cartWith('SKU-10006', 'case12');
    await t.scrollTo({ id: 'cart-delivery' });
    return unless(t.textOf('cart-delivery') === 'FREE', `delivery is ${t.textOf('cart-delivery')}`);
  } },
  { id: 'coupon-too-early', needs: 'home', bug: 'coupon-minimum', title: 'DIWALI25 on a cart of ₹14,372.98', source: RULES.diwali, async run(t) {
    await t.cartWith('SKU-10006', 'case12');
    await coupon(t, 'DIWALI25');
    return unless(!t.get({ id: 'cart-coupon-applied' }), 'the coupon is accepted');
  } },
  { id: 'coupon-right', needs: 'home', title: 'B2B10 on a cart of ₹14,372.98', source: RULES.b2b10, async run(t) {
    await t.cartWith('SKU-10006', 'case12');
    await coupon(t, 'B2B10');
    return unless(t.textOf('cart-coupon-status').includes('₹1,437.30'), `the coupon says "${t.textOf('cart-coupon-status')}"`);
  } },
  { id: 'cart-total', needs: 'home', bug: 'total-without-delivery', title: 'The total of 6 units of SKU-10009', source: RULES.total, async run(t) {
    await t.cartWith('SKU-10009');
    return unless(t.textOf('cart-bottom-total') === '₹3,113.16', `the total is ${t.textOf('cart-bottom-total')}, not ₹3,113.16`);
  } },
  { id: 'small-order', needs: 'home', bug: 'min-order', title: 'A cart of ₹1,169.16', source: RULES.minimum, async run(t) {
    await t.cartWith('SKU-10018');
    const button = t.get({ id: 'cart-checkout-button' });
    return unless(!!button?.disabled, 'the button "Checkout" can be pressed');
  } },
  { id: 'cart-stays', needs: 'home', bug: 'cart-forgotten', title: 'Close the app and open it again', source: 'story: the cart is kept when the app is closed', async run(t) {
    await t.cartWith('SKU-10009');
    await t.tool('set_condition', { condition: 'app_closed' });
    await t.tool('set_condition', { condition: 'normal' });
    await t.act({ action: 'open_app', wait_seconds: 20 });
    await t.until(() => !!t.get({ id: 'home-screen' }), 15_000);
    await t.open('cart', 'cart-screen');
    return unless(!!t.get({ id: 'cart-item-SKU-10009-single' }), t.get({ id: 'cart-empty' }) ? 'the cart is empty' : 'the product is not in the cart');
  } },

  // ---- other screens
  { id: 'account-looks', needs: 'home', bug: 'credit-cut-off', shows: /₹5,00,000/, title: 'The account looks right', source: 'every value can be read', async run(t) {
    await t.open('account', 'account-screen');
    return (await t.check('account')).map((p) => `${p.problem} (${p.sure}): ${p.what}`);
  } },
  { id: 'all-read', needs: 'home', bug: 'one-stays-unread', title: 'Mark all notifications as read', source: 'the words of the button', async run(t) {
    await t.open('notifications', 'notifications-screen');
    if (!t.get({ id: 'notifications-mark-all-read' })) return ['there is no "Mark all read"'];
    await t.tap({ id: 'notifications-mark-all-read' });
    await t.look();
    return unless(!/unread/.test(t.textOf('header-subtitle')), `the title still says "${t.textOf('header-subtitle')}"`);
  } },
  { id: 'no-internet', needs: 'home', bug: 'offline-silent', title: 'Use the app without internet', source: 'README of StockPilot: a banner says that there is no internet', async run(t) {
    await t.open('orders', 'orders-screen');
    try { await t.tool('set_condition', { condition: 'offline' }); return unless(await t.until(() => !!t.get({ id: 'offline-banner' }), 12_000), 'no message that the internet is gone'); }
    finally { await t.tool('set_condition', { condition: 'normal' }); }
  } },
  { id: 'open-help', needs: 'home', bug: 'help-jumps', shows: /JUMPED/, title: 'Open "Help & FAQs"', source: 'a screen stands still once it is shown', async run(t) {
    await t.open('account', 'account-screen');
    await t.scrollTo({ id: 'account-row-help' });
    const from = t.reported.length;
    await t.tap({ id: 'account-row-help' });
    await t.look();
    return [...flags(t, from), ...unless(!!t.get({ id: 'help-screen' }), 'the help does not open')];
  } },
  { id: 'open-reports', needs: 'home', bug: 'reports-blank', shows: /BLANK/, title: 'Open "Purchase reports"', source: 'story: the reports show the purchases', async run(t) {
    await t.open('account', 'account-screen');
    await t.scrollTo({ id: 'account-row-reports' });
    const from = t.reported.length;
    await t.tap({ id: 'account-row-reports' });
    return flags(t, from);
  } },
  { id: 'open-settings', needs: 'home', title: 'Open the settings', source: 'a screen stands still once it is shown', async run(t) {
    await t.open('account', 'account-screen');
    await t.scrollTo({ id: 'account-row-settings' });
    const from = t.reported.length;
    await t.tap({ id: 'account-row-settings' });
    await t.look();
    return flags(t, from);
  } },
];

const prices = (t: Tester) => t.screen.filter((e) => /^product-price-SKU-/.test(e.id)).map((e) => Number(e.text.replace(/[₹,]/g, '')));
async function pincode(t: Tester, pin: string): Promise<string> {
  await t.open('product/SKU-10009', 'product-title');
  await t.scrollTo({ id: 'product-pincode-input' });
  await t.type('product-pincode-input', pin);
  await t.closeKeyboard();
  await t.scrollAndTap({ id: 'product-pincode-check-button' }, { wait_seconds: 12 });
  await t.until(() => !!t.get({ id: 'product-pincode-result' }), 15_000);
  return t.textOf('product-pincode-result');
}
async function coupon(t: Tester, code: string): Promise<void> {
  await t.scrollTo({ id: 'cart-coupon-input' });
  await t.type('cart-coupon-input', code);
  await t.closeKeyboard();
  await t.tap({ id: 'cart-coupon-apply-button' });
}

/** Screens that the rules of check_screen look at in the original app. Whatever they say there is a false alarm, unless it is in KNOWN. */
export const SWEEP: [link: string, id: string][] = [['home', 'home-screen'], ['catalog', 'catalog-screen'], ['product/SKU-10009', 'product-title'], ['orders', 'orders-screen'], ['notifications', 'notifications-screen'], ['settings', 'settings-screen'], ['help', 'help-screen'], ['reports', 'reports-screen'], ['messages', 'messages-screen'], ['quick-list', 'quick-list-screen'], ['seller', 'seller-hub-screen'], ['kyc', 'kyc-screen'], ['compare', 'compare-screen']];

/** Real faults that StockPilot had before anything was planted. A person looked at the picture of each one. */
export const KNOWN: { shows: RegExp; what: string }[] = [
  { shows: /Forgot password\?/, what: 'Login: "Forgot password?" is cut off at the right edge' },
];

// ---- tests that Vortex writes and proves
const id = (value: string) => ({ by: 'id', value });
const SIGN_IN = [
  { do: 'tap', element: id('onboarding-skip-button') },
  { do: 'type', element: id('login-email-input'), text: 'buyer@stockpilot.in' },
  { do: 'type', element: id('login-password-input'), text: 'Pilot@123' },
  { do: 'tap', element: id('login-title') }, // closes the keyboard
  { do: 'tap', element: id('login-submit-button') },
  { do: 'wait_for', element: id('otp-sms-banner') },
  { do: 'tap', element: id('otp-sms-banner') },
  { do: 'enter' }, // closes the keyboard, which covers the button
  { do: 'tap', element: id('otp-verify-button') },
  { do: 'wait_for', element: id('home-screen') },
  { do: 'tap', element: { by: 'label', value: 'Close offer' }, only_if_shown: true },
];
/** Not "scroll to": that stops as soon as the control is on the screen, which can be under the bar with "Add to cart". */
const SCROLL = { do: 'scroll', direction: 'down' };
const product = (sku: string) => [{ do: 'open_link', url: `stockpilot://product/${sku}` }, { do: 'wait_for', element: id('product-title') }];
export interface Proof { name: string; bug: string; rule: keyof typeof RULES; steps: object[]; check: { kind: 'text' | 'disabled'; element: object; expected?: string } }
export const PROOFS: Proof[] = [
  { name: 'bulk price', bug: 'tier-price', rule: 'tiers', check: { kind: 'text', element: id('product-total'), expected: '₹4,408.40' }, steps: [...SIGN_IN, ...product('SKU-10009'),
    SCROLL, SCROLL, { do: 'type', element: id('product-qty-value'), text: '10' }, { do: 'enter' }] },
  { name: 'free delivery', bug: 'delivery-fee', rule: 'delivery', check: { kind: 'text', element: id('cart-delivery'), expected: 'FREE' }, steps: [...SIGN_IN, ...product('SKU-10006'),
    SCROLL, SCROLL, { do: 'tap', element: id('product-variant-case12') }, { do: 'tap', element: id('product-add-to-cart-button') },
    { do: 'open_link', url: 'stockpilot://cart' }, { do: 'wait_for', element: id('cart-clear-button') }, { do: 'scroll_to', element: id('cart-delivery') }] },
  { name: 'cart total', bug: 'total-without-delivery', rule: 'total', check: { kind: 'text', element: id('cart-bottom-total'), expected: '₹3,113.16' }, steps: [...SIGN_IN, ...product('SKU-10009'),
    { do: 'tap', element: id('product-add-to-cart-button') }, { do: 'open_link', url: 'stockpilot://cart' }, { do: 'wait_for', element: id('cart-clear-button') }] },
  { name: 'minimum order', bug: 'min-order', rule: 'minimum', check: { kind: 'disabled', element: id('cart-checkout-button') }, steps: [...SIGN_IN, ...product('SKU-10018'),
    { do: 'tap', element: id('product-add-to-cart-button') }, { do: 'open_link', url: 'stockpilot://cart' }, { do: 'wait_for', element: id('cart-clear-button') }] },
];
