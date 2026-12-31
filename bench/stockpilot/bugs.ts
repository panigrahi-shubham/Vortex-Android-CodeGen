// The 20 faults of the benchmark. They are put into a temporary copy of StockPilot, never into its repository.
// Each one breaks something that StockPilot itself promises: in its FAQ, its README, or the words on its own screens.

export type BugKind = 'validation' | 'calculation' | 'layout' | 'missing' | 'order' | 'search' | 'loading' | 'blank' | 'crash' | 'state' | 'condition';
export interface Edit { file: string; find: string; put: string }
export interface Bug { id: string; kind: BugKind; what: string; edits: Edit[] }

/** The version of StockPilot that these edits fit. */
export const STOCKPILOT = { repo: 'panigrahi-shubham/stockpilot-android', commit: '283879b596ad4ce1f1b6a12583de874df8010668', app: 'com.stockpilot.b2b' };

const CATALOG = 'src/data/catalog.ts', CART = 'src/state/cart.ts', PRODUCT = 'src/app/product/[sku].tsx', LOGIN = 'src/app/login.tsx', STATE = 'src/state/AppContext.tsx', API = 'src/data/api.ts', HELP = 'src/app/help.tsx';

export const BUGS: Bug[] = [
  { id: 'email-format', kind: 'validation', what: 'The login takes an email without "@"', edits: [{ file: LOGIN, find: "    else if (!validators.email(email)) e.email = 'Enter a valid email address';\n", put: '' }] },
  { id: 'footer-overlap', kind: 'layout', what: 'The version number lies on top of "Terms of Trade" on the login screen', edits: [{ file: LOGIN, find: `<Pressable testID="login-terms-link" onPress`, put: `<Pressable testID="login-terms-link" style={{ marginBottom: -21 }} onPress` }] },
  { id: 'reset-no-way-back', kind: 'missing', what: 'After "Send reset link" the button "Back to sign in" is gone', edits: [{ file: 'src/app/forgot-password.tsx', find: `          <Button testID="forgot-password-back-button" title="Back to sign in" onPress={() => router.back()} style={{ marginTop: 16 }} />\n`, put: '' }] },
  { id: 'credit-cut-off', kind: 'layout', what: 'The credit limit in the account does not fit into its box', edits: [{ file: 'src/app/(main)/(tabs)/account.tsx', find: `<Text testID={testID} style={[font.bodyStrong, { color: c.text, flex: 1 }]} selectable>`, put: `<Text testID={testID} numberOfLines={testID === 'account-credit-limit' ? 1 : undefined} style={[font.bodyStrong, testID === 'account-credit-limit' ? { color: c.text, width: 34 } : { color: c.text, flex: 1 }]} selectable>` }] },
  { id: 'sort-reversed', kind: 'order', what: 'Sorting by the lowest price starts with the highest price', edits: [{ file: API, find: 'list.sort((a, b) => (glitch ? b.price - a.price : a.price - b.price));', put: 'list.sort((a, b) => b.price - a.price);' }] },
  { id: 'sku-search', kind: 'search', what: 'Searching for a SKU finds nothing', edits: [{ file: API, find: ' || p.sku.toLowerCase() === s || p.ean === s,', put: ' || p.ean === s,' }] },
  { id: 'tier-price', kind: 'calculation', what: 'The bulk price for 10 units starts only at 11 units', edits: [{ file: CATALOG, find: 'find((t) => totalUnits >= t.min) ?? p.tiers[0];\n  return round(', put: 'find((t) => totalUnits > t.min) ?? p.tiers[0];\n  return round(' }] },
  { id: 'moq-ignored', kind: 'validation', what: 'Fewer units than the minimum order quantity can be added', edits: [{ file: PRODUCT, find: "    if (totalUnits < p.moq) return `Minimum order quantity is ${p.moq} units`;\n", put: '' }] },
  { id: 'delivers-to-delhi', kind: 'validation', what: 'The product page promises delivery to Delhi, which is not served', edits: [{ file: 'src/data/seed.ts', find: "'110': { city: 'New Delhi', state: 'Delhi', serviceable: false }", put: "'110': { city: 'New Delhi', state: 'Delhi', serviceable: true }" }] },
  { id: 'copy-crash', kind: 'crash', what: 'Copying the SKU crashes the app', edits: [{ file: PRODUCT, find: `                onPress={async () => {
                  await Clipboard.setStringAsync(p.sku);
                  toast.show(\`\${p.sku} copied to clipboard\`, 'success');
                }}`, put: `                onPress={() => {
                  const code = p.sku.split('_')[1].trim();
                  Clipboard.setStringAsync(code).then(() => toast.show(\`\${code} copied to clipboard\`, 'success'));
                }}` }] },
  { id: 'endless-loading', kind: 'loading', what: 'Products that are out of stock never open: the page loads forever', edits: [{ file: API, find: "if (!p) throw new ApiError('NOT_FOUND', `No product found for ${sku}.`);\n", put: "if (!p) throw new ApiError('NOT_FOUND', `No product found for ${sku}.`);\n    if (p.stock === 0) await new Promise<void>(() => {});\n" }] },
  { id: 'delivery-fee', kind: 'calculation', what: 'Delivery costs ₹250 also above ₹10,000', edits: [{ file: CART, find: 'subtotal >= FREE_DELIVERY_ABOVE ? 0', put: 'subtotal >= 2 * FREE_DELIVERY_ABOVE ? 0' }] },
  { id: 'total-without-delivery', kind: 'calculation', what: 'The total leaves out the delivery fee', edits: [{ file: CART, find: 'round(subtotal - couponDiscount + gst + delivery)', put: 'round(subtotal - couponDiscount + gst)' }] },
  { id: 'coupon-minimum', kind: 'validation', what: 'DIWALI25 works below its minimum of ₹25,000', edits: [{ file: CART, find: '  if (subtotal < c.min) return', put: "  if (subtotal < c.min && code.trim().toUpperCase() !== 'DIWALI25') return" }] },
  { id: 'min-order', kind: 'validation', what: 'An order below ₹2,000 can go to checkout', edits: [{ file: CART, find: 'minOrderOk: subtotal >= MIN_ORDER_VALUE,', put: 'minOrderOk: subtotal > 0,' }] },
  { id: 'one-stays-unread', kind: 'state', what: '"Mark all read" leaves one notification unread', edits: [{ file: STATE, find: 'notifications: s.notifications.map((n) => ({ ...n, read: true })) }))', put: 'notifications: s.notifications.map((n, i) => (i ? { ...n, read: true } : n)) }))' }] },
  { id: 'cart-forgotten', kind: 'state', what: 'The cart is empty after the app was closed', edits: [{ file: STATE, find: "= ['hydrated', 'pendingUser', 'promoShownThisSession'];", put: "= ['hydrated', 'pendingUser', 'promoShownThisSession', 'cart'];" }] },
  { id: 'offline-silent', kind: 'condition', what: 'Without internet the app says nothing', edits: [{ file: 'src/components/chrome.tsx', find: '  if (!realOffline && !simulatedOffline) return null;', put: '  if (!simulatedOffline) return null;' }] },
  { id: 'help-jumps', kind: 'layout', what: 'A notice pushes the help page down after it was already shown', edits: [
    { file: HELP, find: "import React, { useState } from 'react';", put: "import React, { useEffect, useState } from 'react';" },
    { file: HELP, find: '  const [open, setOpen] = useState<number | null>(null);\n', put: '  const [open, setOpen] = useState<number | null>(null);\n  const [late, setLate] = useState(false);\n  useEffect(() => { const id = setTimeout(() => setLate(true), 1100); return () => clearTimeout(id); }, []);\n' },
    { file: HELP, find: '        <View testID="faq-list" style={{ gap: 10 }}>', put: '        {late ? <Card style={{ height: 96 }}><Text style={[font.body, { color: c.text }]}>Our support team is available on public holidays too.</Text></Card> : null}\n        <View testID="faq-list" style={{ gap: 10 }}>' },
  ] },
  { id: 'reports-blank', kind: 'blank', what: 'The purchase reports open an empty screen', edits: [{ file: 'src/app/reports.tsx', find: '  return (\n    <Screen testID="reports-screen">', put: '  if (cols.length) return <Screen testID="reports-screen">{null}</Screen>;\n\n  return (\n    <Screen testID="reports-screen">' }] },
];

/** Puts the faults into the text of the files. Throws when a place is not there exactly once. */
export function plant(read: (file: string) => string, bugs: Bug[] = BUGS): Map<string, string> {
  const files = new Map<string, string>();
  for (const b of bugs) for (const e of b.edits) {
    const now = files.get(e.file) ?? read(e.file).replaceAll('\r\n', '\n'), parts = now.split(e.find);
    if (parts.length !== 2) throw new Error(`${b.id}: the place in ${e.file} was found ${parts.length - 1} times instead of once. StockPilot has changed; the benchmark was made for commit ${STOCKPILOT.commit}.`);
    files.set(e.file, parts.join(e.put));
  }
  return files;
}
