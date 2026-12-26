// Runs inside the web page of the app (WebView). Read-only: it never changes the page and never reads what a field contains.
// Each function must stand alone, because its source is sent to the page. The selectors are data for querySelectorAll and
// XPath; nothing from an AI answer is ever run as code.

export function describeElement(recorded) {
  const ATTRIBUTES = /^(?:id|class|role|type|name|placeholder|title|alt|href|src|for|aria-[a-z]+|data-(?:test|testid|test-id|qa|cy))$/;
  const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim();
  const isField = (el) => /^(?:input|textarea|select)$/i.test(el.tagName) || el.isContentEditable;
  const shown = (el) => !/^(?:script|style|template|noscript)$/i.test(el.tagName);
  const textOf = (el) => (isField(el) || el.querySelector('input,textarea,select,[contenteditable]') ? '' : norm(el.innerText || el.textContent));
  const all = (s) => {
    if (s.by === 'css') return Array.from(document.querySelectorAll(s.value));
    const r = document.evaluate(s.value, document, null, 7, null);
    return Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i));
  };
  let found;
  try { found = all(recorded); } catch { found = []; }
  const el = found[0];
  if (found.length !== 1) return { matches: found.length, url: location.href };
  const outline = (node, depth) => {
    const out = { tag: node.tagName.toLowerCase(), attributes: {} };
    for (const a of node.attributes) if (ATTRIBUTES.test(a.name)) out.attributes[a.name] = norm(/^(?:href|src)$/.test(a.name) ? a.value.replace(/^data:.*/i, 'data:').replace(/[?#].*$/, '') : a.value).slice(0, 300);
    const kids = depth > 0 && !isField(node) ? Array.from(node.children).filter(shown).slice(0, 5) : [];
    if (kids.length) out.children = kids.map((k) => outline(k, depth - 1));
    const text = textOf(node);
    if (text) out.text = text.slice(0, 300);
    return out;
  };
  const parent = el.parentElement;
  const row = parent ? Array.from(parent.children).filter(shown) : [];
  const at = row.indexOf(el), siblings = [];
  for (let i = 1; i <= 3 && at >= 0; i++) for (const near of [row[at - i], row[at + i]]) if (near) siblings.push(outline(near, 0));
  const above = parent && !/^(?:body|html)$/i.test(parent.tagName) ? outline(parent, 0) : null;
  if (above) delete above.text; // it repeats the texts of the siblings
  const own = outline(el, 2);
  const fieldLabel = norm(el.labels?.[0]?.innerText);
  const text = textOf(el);
  return { matches: 1, url: location.href, tag: own.tag, editable: isField(el), fieldLabel, text: text.slice(0, 300), attributes: own.attributes,
    name: norm(el.getAttribute('aria-label') || fieldLabel || el.getAttribute('placeholder')).slice(0, 200) || text.slice(0, 200) || el.id || own.tag,
    around: { element: own, parent: above, siblings } };
}

export function tryLocators(recorded, selectors) {
  const all = (s) => {
    if (s.by === 'css') return Array.from(document.querySelectorAll(s.value));
    const r = document.evaluate(s.value, document, null, 7, null);
    return Array.from({ length: r.snapshotLength }, (_, i) => r.snapshotItem(i));
  };
  const safe = (s) => { try { return all(s); } catch { return null; } };
  const target = safe(recorded) || [];
  return { matches: target.length, url: location.href, results: selectors.map((s) => { const r = safe(s); return { count: r ? r.length : -1, same: !!r && r[0] === target[0] }; }) };
}
