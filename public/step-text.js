// Plain sentences for recorded steps: "Tap [Search]", "Check [Total] has text "5"". No DOM and no device here.
import { conditionText } from './logic-tools.js';
import { addressText, answerText } from './network-tools.js';

/** Can this step be "Skip if not shown"? It needs a tap, and an element to look for. The same rule is in src/model/recording.ts. */
export const canBeOptional = (st) => ['tap', 'longpress', 'doubletap'].includes(st.type) && !!st.target?.parts && st.target.kind !== 'coordinate' && st.mode !== 'coord' && !st.visualTarget;

const KEYS = { BACK: 'Back', HOME: 'Home', ENTER: 'Enter', APP_SWITCH: 'App switch' };
const quote = (x) => `“${x ?? ''}”`;
const seconds = (ms) => `${Math.round((ms || 0) / 100) / 10} s`;
const condition = (a) => ['text', 'contains'].includes(a.assertion) ? `${a.assertion === 'text' ? 'has text' : 'contains'} ${quote(a.expected)}` : conditionText(a);
const typed = (st) => (st.secretEnv ? '••••' : quote(st.args?.text));

/**
 * Returns { verb, target, tail, tone }. `target` is the control the step uses (shown as a chip).
 * tone: '' for actions, 'check', 'logic' or 'fail'.
 */
export function stepText(st) {
  if (st.optional && canBeOptional(st)) { const t = stepText({ ...st, optional: false }); return { ...t, tail: [t.tail, 'if it is shown'].filter(Boolean).join(' ') }; }
  const a = st.args || {}, title = plainTitle(st.title || '');
  const say = (verb, target = '', tail = '', tone = '') => ({ verb, target, tail, tone });
  switch (st.type) {
    case 'tap': return say('Tap', title);
    case 'longpress': return say('Long-press', title);
    case 'doubletap': return say('Double-tap', title);
    case 'type': return say('Type into', title, typed(st));
    case 'type_focused': return say('Type into the focused field', '', typed(st));
    case 'clear': return say('Clear', title);
    case 'scroll_to': return say('Scroll to', title);
    case 'swipe': return say('Swipe', '', a.direction || '');
    case 'press': return say('Press', '', KEYS[a.key] || a.key || title);
    case 'sleep': return say('Wait', '', seconds(a.ms));
    case 'assert': return say('Check', title, condition(a), 'check');
    case 'wait_visible': return say('Wait until', title, 'is visible', 'check');
    case 'wait_hidden': return say('Wait until', title, 'disappears', 'check');
    case 'wait_enabled': return say('Wait until', title, 'is enabled', 'check');
    case 'hide_keyboard': return say('Hide the keyboard');
    case 'launch_app': return say('Open the app');
    case 'close_app': return say('Close the app');
    case 'deep_link': return say('Open link', '', a.url || '');
    case 'check_activity': return say('Check the screen is', title || String(a.activity || '').split('/').pop(), '', 'check');
    case 'checkpoint': return say('Take a screenshot', '', a.name || '');
    case 'adb_command': return say('Run ADB command', title);
    case 'network': return say('Fake the server for', addressText(a), `with ${answerText(a)}`);
    case 'network_reset': return say('Back to the real server');
    case 'if': return say('If', title, condition(a) + (a.waitMs ? `, waiting up to ${seconds(a.waitMs)}` : ''), 'logic');
    case 'else_if': return say('Otherwise, if', title, condition(a) + (a.waitMs ? `, waiting up to ${seconds(a.waitMs)}` : ''), 'logic');
    case 'else': return say('Otherwise', '', '', 'logic');
    case 'end': return say('End', '', '', 'logic');
    case 'repeat': return say('Repeat', '', `${a.times ?? 2} times`, 'logic');
    case 'repeat_while': return say(a.until ? 'Repeat until' : 'Repeat while', title, `${condition(a)}, at most ${a.maxLoops ?? 20} times`, 'logic');
    case 'break': return say('Leave the repeat', '', '', 'logic');
    case 'fail': return say('Fail with', '', quote(a.message), 'fail');
    default: return say(String(st.type || 'Step').replace(/_/g, ' '), title);
  }
}
/** The whole sentence as text, for messages and screen readers. */
export const stepSentence = (st) => { const t = stepText(st); return [t.verb, t.target && `"${t.target}"`, t.tail].filter(Boolean).join(' '); };

// Class names only: an ordinary word such as "Button" or "View" can be the real text of a control.
const CLASS_NAME = /^(EditText|AutoCompleteTextView|MultiAutoCompleteTextView|TextView|ImageView|ImageButton|CheckBox|RadioButton|RecyclerView|ListView|ScrollView|HorizontalScrollView|GridView|WebView|ViewGroup|CardView|(Frame|Linear|Relative|Constraint|Coordinator)Layout)$/;
/** A control without a name is recorded under its class. Show that in plain words; the recording and the test keep the class. */
export const plainTitle = (title) => (CLASS_NAME.test(title) ? controlKind(title) : title);

/** What a tester would call a control class: android.widget.EditText -> "Text field". */
export function controlKind(type = '') {
  const t = String(type).split('.').pop();
  return [[/EditText|AutoComplete|TextField|SearchView/i, 'Text field'], [/RadioButton/i, 'Option'], [/CheckBox/i, 'Checkbox'], [/Switch|Toggle/i, 'Switch'],
    [/Button/i, 'Button'], [/Image/i, 'Picture'], [/WebView/i, 'Web page'], [/Spinner/i, 'Drop-down'], [/Text/i, 'Text'],
    [/RecyclerView|ListView|ScrollView|GridView/i, 'List'], [/Layout|ViewGroup|^View$|CardView/i, 'Area']].find(([re]) => re.test(t))?.[1] || t || 'Control';
}
