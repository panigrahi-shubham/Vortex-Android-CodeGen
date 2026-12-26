// Names that a framework made up (class names, IDs). They change with the next build of the page, so they are never used.
// Same list as in the Vortex web recorder.
const GENERATED_PATTERNS: RegExp[] = [
  /^[a-f0-9]{8,}$/i,
  /(?=[a-f0-9]*\d)(?=[a-f0-9]*[a-f])[a-f0-9]{6,}/i,
  /^css-[a-z0-9]+/i,
  /^sc-[a-z0-9]+/i,
  /^jsx-\d+/,
  /^ember\d+/i,
  /^:r[0-9a-z]*:$/i,
  /^:[a-z0-9]+:$/i,
  /^(?:mui|react-select|radix|headlessui|downshift|rc-tabs|ant)-.*\d/i,
  /^ng-(?:tns|star|untouched|pristine|valid|invalid|dirty|touched)/,
  /^_?ngcontent/,
  /__[A-Za-z0-9_-]{5,}$/,
  /^[A-Za-z]+_[A-Za-z]+__[A-Za-z0-9]{4,}$/,
  /^makeStyles-/,
  /\d+$/, // numbers at the end ("item-42", "field3")
  /^\d/,
  /^[a-z]{1,3}\d{2,}/i,
  /^(?:yui|ext-gen|gwt-uid|x-auto)/i,
];

export function looksGenerated(name: string | null | undefined): boolean {
  const n = (name ?? '').trim();
  if (!n) return true;
  if (n.length > 40) return true;
  return GENERATED_PATTERNS.some((re) => re.test(n));
}

const UTILITY_EXACT = new Set([
  'active', 'show', 'shown', 'hide', 'hidden', 'fade', 'open', 'opened', 'closed', 'selected', 'focus', 'focused',
  'hover', 'disabled', 'enabled', 'visible', 'invisible', 'row', 'col', 'container', 'container-fluid', 'clearfix',
  'flex', 'grid', 'block', 'inline', 'inline-block', 'relative', 'absolute', 'fixed', 'sticky', 'static',
  'truncate', 'underline', 'uppercase', 'lowercase', 'capitalize', 'italic', 'antialiased', 'sr-only',
  'btn', 'collapse', 'collapsed', 'in', 'rounded', 'shadow', 'border', 'grow', 'shrink', 'transition', 'transform', 'outline', 'ring', 'italic', 'pull-left', 'pull-right', 'small', 'large', 'dark', 'light',
]);

const UTILITY_PREFIX =
  /^-?(?:m|p)[trblxyse]?-|^(?:w|h|min-w|min-h|max-w|max-h|gap|space-[xy]|inset|top|left|right|bottom|z|order|col|row|grid-cols|grid-rows|basis|grow|shrink|flex|items|justify|content|self|place|text|font|leading|tracking|bg|border|rounded|shadow|opacity|ring|outline|cursor|select|overflow|transition|duration|ease|delay|animate|transform|scale|rotate|translate|skew|origin|fill|stroke|align|whitespace|break|d|float|position|is|has|js|u|btn|col-sm|col-md|col-lg|col-xl|offset|g|gx|gy|fs|fw|lh|ms|me|ps|pe|mx|my|px|py|mt|mb|ml|mr|pt|pb|pl|pr)-/;

export function looksUtilityClass(cls: string): boolean {
  if (!cls) return true;
  if (/[:[\]/!@]/.test(cls)) return true; // tailwind variants and arbitrary values
  if (UTILITY_EXACT.has(cls)) return true;
  return UTILITY_PREFIX.test(cls);
}
