# Vortex guide

Every feature, with its limits. New here? Start with the [README](../README.md).

- [The Record screen](#the-record-screen): how to click, check and change steps
- [If and repeat](#if-and-repeat): decisions and loops without code
- [Skip if not shown](#skip-if-not-shown): popups that do not always appear
- [Suggested next steps](#suggested-next-steps): what **Probably next** knows, and what it never suggests
- [Suggest better locator](#suggest-better-locator): steadier ways to find a control; AI help is optional
- [Save, export and replay](#save-export-and-replay): Plain, page objects, and your own changes
- [Named test scenarios](#named-test-scenarios): one test, many values
- [Launch values](#launch-values): start the app with `env=staging`
- [Fake server answers](#fake-server-answers): no internet, server errors, slow answers
- [Web pages inside the app (WebView)](#web-pages-inside-the-app-webview): record on the page itself
- [Phones, typing and ADB commands](#phones-typing-and-adb-commands): Wi-Fi, the keyboard, direct commands
- [Start with a real phone: details](#start-with-a-real-phone-details): several phones, other project folders
- [All start options](#all-start-options): ports, folders, devices

## The Record screen

![Record screen: the phone, what to do with the chosen control, and the test as plain sentences](images/record-screen.png)

The colour behind the phone shows what a click does:

- **Choose** (blue, the default): click a control, then choose what the test should do with it. The click does not touch the phone.
- **Tap live** (yellow): every click taps the phone and adds a step. Drag to swipe.

1. Click a control on the phone, or find it by name in the list. The panel offers three kinds of steps: **Do it on the phone** (tap, type, long-press and more), **Check** (visible, enabled, text and more), and **Decide** (If and Repeat). Only the first group touches the phone.
2. New steps go to the dashed line, **New steps go here**. Press **+** on a step to move the line below it. Press **···** to edit, move, duplicate or add steps above it. **Undo** takes back changes to the step list; it does not undo anything on the phone.
3. Press **Refresh** after using the phone by hand. Prefer controls with an ID or a label: **How the test finds it** shows the locator, its matches and other choices. Taps by picture or position are under **More ways**.
4. Name the test and its module, add checks for the important results, then press **Run test**. It saves the test when needed and runs it. **Save** only saves.
5. Use **Tests** to open or run a saved test; each one shows its last result. **Results** keeps every run. A failed run says why, including app crashes the phone logged, **Fix this step** opens the test at the step that failed, and **Copy bug report** gives a text ready to send.

**More** under the phone has typing into the focused field, keyboard keys, other click actions (long-press, swipe, scroll to), app start and close, links and screenshots. **More** at the top has phones and Wi-Fi, the setup check, web pages inside the app, ADB commands and speed benchmarks. Script format, screen capture, app package and test data are in **Test settings**.

If a screen took more than 3 seconds while recording, Plain and POM exports wait longer for the steps that follow it (10 to 30 seconds at most). The test moves on as soon as the element appears.

**Fast capture** reads one fresh hierarchy and screenshot after an action. **Wait until the screen settles** compares consecutive hierarchies. **Quick picture** reads only a screenshot and invalidates old hit targets until a full refresh.

Drafts preserve recording steps, package, device identity and capture policy in browser storage and `.vortex/recording-draft.json`. Revision checks prevent conflicting tabs from silently overwriting each other. Save to the project for a durable recording history.

## If and repeat

Add decisions and loops without writing code. Purple steps are logic, and the steps inside a block are indented. Every block is closed for you, and deleting or moving one keeps it whole.

1. Choose the control the decision depends on, for example the Search box, then **Do steps only if…**.
2. Pick what must be true (visible, enabled, checked, has the text, contains the text, count and their opposites) and how long to wait for it (0 checks once). A missing control counts as "no"; it does not fail the test.
3. Add the steps for "yes". They go inside the If. For the other case, press **+** on **Otherwise** and add its steps. To continue after the block, press **+** on **End of If**.

| Step | How to add it | What the test does |
| --- | --- | --- |
| **If** / **Otherwise** | **Do steps only if…** on a control | Runs only the first branch whose check is true. **··· → Add Otherwise, if…** adds another condition. |
| **Repeat** | **Add repeat** under the steps | Runs the steps inside 1–500 times. Change the count with **−** and **+**. |
| **Repeat while** / **until** | **Repeat steps while…** on a control | Repeats while, or until, the check is true. It fails the test after the limit you set (default 20). |
| **Leave the repeat** | Shown under the steps when the dashed line is inside a repeat | Leaves the nearest repeat. Use it inside an If. |
| **Fail with** | **Add fail message** under the steps | Stops the test with your message, for example under an Otherwise that must not happen. |

To put steps you already have inside a block, tick **Put steps I already have inside** in the form and enter the first and last step. **··· → Edit…** changes the limit, wait time or text. **Things to check** appears above the steps when something needs attention, such as an empty repeat, a test without checks, or a button that looks like a popup. **Go to step** shows the step.

Logic is exported in Plain and POM. Checks work on app controls, not on WebView page elements. The legacy single-file format does not support logic steps.

## Skip if not shown

For a popup, a permission question or an offer that does not always appear. Open **···** on the tap that closes it and tick **Skip if not shown**. The test waits up to 3 seconds for the control, or 10 to 30 seconds right after a screen that was slow while recording. If it appears, the step runs; if not, the test goes on without it. Checks added to that step are skipped with it. It works for steps that use a locator, not for a position on the screen. Do not use it for a control that must be there, because the test would no longer notice that it is missing.

## Suggested next steps

**Probably next**, under the dashed line, shows up to three likely steps. Click one, or press **1**, **2** or **3**. Each suggestion gives its reason, and says whether it acts on the phone, asks you for text, or only adds a check to the test. Nothing happens until you choose one.

- **From your saved tests:** what came next after the same steps in other tests of the same app package, including the text typed there. The more matching steps, the stronger the suggestion. It learns from each test you save.
- **From the screen:** the next empty field, the button after a form, a check that the last tap worked, a loader to wait for, or a message to answer. This works from the first recording.

Vortex suggests only controls that are on the screen now and checks that are true now. It never suggests Delete, Pay, Order or Log out buttons from the screen alone. If a saved test contains one, the suggestion needs a click; the number keys do not run it. Secret text is not saved, so you are asked for it again. WebView steps, taps by picture or position, ADB commands, and If and Repeat are not suggested.

This uses fixed rules and counts, not an AI service, and your tests stay on your computer. Turn it off in **Test settings → Suggest the next step**.

## Suggest better locator

Open **···** on a step, then **Suggest better locator**. Vortex shows up to three locators, best first, with a reason for each. Nothing changes until you choose **Use this**; **Undo** takes it back.

1. Vortex tries its own rules first. If one gives a steady locator, that is the answer and no AI is asked.
2. If not, and AI help is on, it asks Groq, then Claude Code, then Codex, and skips any that is not set up.
3. It tests every suggestion on the live screen. A suggestion counts only if it matches exactly one control, the one you recorded. Generated names and long position chains are refused. **What was tried** lists what was refused and why.
4. If nothing better is found, your locator stays and Vortex says so.

The phone must show the screen of that step. If it has changed so much that Vortex cannot be certain which one you recorded, it asks you to go back or record the step again.

**What to expect on Android.** With a release build, Vortex sees only what Android tells screen readers: an ID, a description and a text. When none of them is unique, no AI can find a locator either, so Vortex says so and asks nobody. The fix is an ID from the developers. For a web page inside the app, a debug build gives much more to work with: record the step through **More → Web page inside the app**.

**Turn on AI help.** It is off by default. Copy `.env.example` to `.env` in the Vortex folder and set `VORTEX_LOCATOR_AI=on`.

| Setting | Meaning |
| --- | --- |
| `VORTEX_LOCATOR_AI` | `on` or `off` (default) |
| `VORTEX_LOCATOR_AI_ORDER` | who is asked, in order; default `groq,claude,codex` |
| `GROQ_API_KEY`, `GROQ_MODEL` | needed for Groq only |

Claude Code and Codex use the login you already have on this computer.

**What is sent.** Only the recorded control, its parent and up to six neighbours, at most 6,000 characters. Phone numbers, emails, codes, tokens, web address queries and everything you typed while recording (from 3 characters) are hidden first. What a field contains is never read. Other text near the control, such as a name or a price, is sent, so keep AI help off for confidential apps. The programs run in an empty folder without tools, and stop after 60 seconds or when you press **Cancel**.

## Save, export and replay

Choose **New test** beside the test name to start a named recording in the current module and export format. If the current recording has unsaved changes, choose **Cancel** to go back and save them, or **Start recording** to discard them. Record your steps and choose **Save**. The first save requires an unused case or file name.

- **Plain:** a standalone TypeScript test file for the case.
- **POM:** page objects, fixtures, test data and tests.
- **Both:** both variants, with one discoverable default target to avoid running the flow twice.

Saving preserves hand-edited output and writes proposed replacements beside it as `.vortex-new`. Resolve pending file review before replay. Module/all runs reject mixed-app batches. Retries require an explicit repeat-safe confirmation because earlier successful actions can change app data again.

Under **Code**, **Copy this file**, **Copy test script** and **Copy all files** regenerate the current recording before copying. Reports distinguish passed, failed, empty, skipped, cancelled and load-error results. Benchmarks label simulated results and can repeat the selected flow's app changes.

The legacy single `.spec.ts` format remains available for supported older actions. Appium/Python execution is retired; old generated files remain user data.

## Named test scenarios

1. Record the Market Insights flow. Open the page, fill the email field, tap **Subscribe**, and record a text assertion on the status message.
2. Open **Test settings → Test data**. Press **Change per row** beside the email step and beside the status check, and name the columns `email` and `expected`. Steps you leave alone use the recorded value in every row.
3. Press **Add a row**. It starts with the recorded values: change them in the table. Or paste these rows under **Edit as JSON**.

```json
[
  { "name": "Valid email", "values": { "email": "reader@example.test", "expected": "Subscribed: reader@example.test" } },
  { "name": "Empty email", "values": { "email": "", "expected": "Enter an email address" } }
]
```

4. Choose **Use this data**, save the project, and run the case from **Tests**. Each row gets its own test in Plain and POM. If an assertion fails, the report shows the row name and the recorded step. A pass on retry appears separately from a first-attempt pass.

Each row needs a unique name and a value for every bound column. Text and contains assertions accept strings. Count assertions take nonnegative integers. For a sensitive input, mark the recorded step sensitive and use an environment reference such as `{ "env": "VORTEX_SECRET_EMAIL" }` in its column. The generated test checks every row's required variables before starting the first test.

Scenario recordings use schema version 2. Recordings without scenarios continue to use version 1 and can be reopened in V6. For benchmarks or legacy single-file export, use a recording without scenario rows.

## Launch values

Some apps read values when they start, for example to use a test server or to skip the tour. Ask the developers of your app which names it reads. On Android they are string extras of the start intent.

1. Open **Test settings → Launch values** and write one `name=value` on each line, such as `env=staging`.
2. Choose **Save and restart the app** to record against the app started that way. The restart is not a step.
3. Record, save and run as usual. The test passes the values each time it starts the app.

The values are saved with the test and visible in its code, so do not put passwords there. The names and values are up to your app: if it does not read them, nothing changes and there is no error. Running such a test needs MobileWright 1.5 or newer; Vortex says so when an older one is installed.

## Fake server answers

See what the app shows without internet, with a server error, with an empty list or with a slow server. Only the app on this phone gets the fake answer; the server itself does not change.

**It needs a debug build of the app** that sends its requests with OkHttp (most Android and React Native apps do). It does not work with release builds, or for web pages inside the app (WebView). Vortex tells you when the app is a release build. It also needs MobileWright 1.6 or newer.

1. Open the app on the phone, then choose **More ▾ → Fake a server answer…** under the phone.
2. Say which requests: write a part of the address, such as `/api/orders`, or leave it empty for all of them. If you do not know the address, press **Show me what the app asks for**, close the window, use the app and press **Choose a request** in the yellow bar.
3. Choose what the app gets back: **No internet**, **A server error**, **The real answer, but late** or **My own answer**. Tick **Only the first time** to test a "Try again" button.
4. Press **Use it now and add the step**. The first connection can take a minute. Use the app, and add a check for what it should show, for example that the error message is visible.
5. Press **Back to the real server** in the yellow bar when the rest of the test needs real answers. This is a step too.

**Add the step only** records the step without trying it, for example when the phone has the release build but the test will run on a debug build. **··· → Edit…** changes a saved answer.

Good to know: requests that the app sends while it is still starting get the real answer. The list of requests shows no values after the `?`, and is not saved. Your own answer is saved in the test and visible in its code, so do not put real customer data there. Fake answers are switched off on the phone before every test run; the test sets its own.

## Web pages inside the app (WebView)

1. Navigate to the intended WebView on the phone.
2. Open **More → Web page inside the app (WebView)**, choose **Find pages / refresh**, explicitly select a page, and choose **Inspect page**.
3. Search by text, label, DOM ID or CSS. Select an element. Its CSS selector, state and bounds are under **For developers: CSS selector and details**.
4. Under **When you press a button below**, choose if the app should do the action now, then add the step.
5. Save and replay using Plain, POM or Both. Review a destination or persisted-result assertion for each important action.

| Control | Acts on the app now? | Recording behavior |
| --- | --- | --- |
| Inspect / select / copy CSS | No | Reads the current DOM |
| Add step only | No | Appends a replay step |
| Run & record: tap, type, clear | Yes | Appends a confirmed completed step |
| Add assertion | No | Appends a check for replay |

Type replaces the field's value; clear empties it. Live actions use the supported MobileWright DOM primitives: `click()`, the native value setter, and input/change events. They do not provide trusted OS touch or keyboard events.

![The window for web pages inside the app: choose the page, the element, and what the test should do](images/web-page.png)

*The picture shows the sample page of the practice phone.*

**Practise without a phone:** the sample page needs Chromium. Install it once with `node node_modules/playwright/cli.js install chromium`, then start `npm run mock`. Click the **Market Insights** card, choose **Tap it**, then **Open the web page elements** above the phone.

### Sensitive input

Sensitive typing uses two separate values:

- **Environment variable:** the reference saved for future replay, such as `VORTEX_SECRET_WEB_INPUT`. Set that variable on the host before replay.
- **Value for this live action:** the one-time input sent during execution. Vortex excludes it from recorded input, action receipts and command-line arguments.

Password fields require an environment reference. DOM collection excludes field values, but an app can still echo input into visible text, URLs or screenshots. Review artifacts before sharing them.

### Recover an interrupted action

Use **Recover last action result** after losing a browser response. Vortex stores sanitized receipts in `<state-dir>/webview-actions/`; repeating the same request ID returns its result without dispatching the action again. Recovery inserts a completed step once and checks the matching app/device.

If the action completed but screen capture failed, keep the recorded step and inspect again. If its outcome is unknown, check the app and explicitly choose **I reviewed the outcome** before starting a new live request. Keep the state folder and pending browser receipt ID for recovery. This protection does not guarantee exactly-once business effects across different request IDs or retries inside the app.

### WebView limits

- Inspectable, visible **top-level light DOM** only. Frames and shadow DOM are not traversed.
- Up to **400 elements**, scanning at most **3000 candidates** per snapshot. Truncation is reported.
- Bounds are **CSS pixels**, independently of Android screenshot coordinates; there is no synchronized DOM overlay.
- Several pages require reliable native-to-page mapping before replay steps can be added. Ambiguous mappings remain inspection/copy-only.
- Native capture changes invalidate DOM targets. Live dispatch also rechecks page identity, unique matching, visibility, enabled/editable state and covering controls.
- Plain/POM exports guard the recorded page protocol, origin and path. Legacy export refuses DOM steps.
- No remote phone tunnel is created. A USB phone attached to another computer is not automatically visible to this host.

When no inspectable page is exposed, start with native text or IDs. For controls visible only in the screenshot, choose **Use visual taps**, click the control, then add a check for the expected result. See [WebView details](WEBVIEW_AND_VISUAL.md).

## Phones, typing and ADB commands

Press the phone status at the top, or open **More → Devices and Wi-Fi connection**, to refresh the list, select a ready device, or recover the selected device after reconnecting it. Recovery keeps recorded steps, invalidates old targets and requires a fresh screen. It never silently selects another phone. Selection applies to the current session; startup defaults use `--device` and `--mobilecli-device`.

For an already-paired Wi-Fi device, enter its address under **Connect over Wi-Fi**, such as `192.168.1.40:5555`, choose **Connect**, then **Select** it in the list. The Mobilecli ID, when it differs from the ADB serial, goes under **Second name of the phone**. Pair on the Vortex host separately. Mock mode refuses physical connection commands.

**More → Type into the focused field** (under the phone) appends printable ASCII to the already-focused field using ADB. It does not select or clear existing text. Its recorded value defaults to `VORTEX_SECRET_FOCUSED_TEXT`; screenshot-only feedback is the default. **Tap keyboard keys by position** records explicit coordinates for keys absent from the hierarchy, until you choose another click action.

**More → ADB commands** supports presets and explicit argument arrays, separate run/record modes, configurable timeouts, capture choices, command copying and binary downloads. Commands target the selected serial. Host shell syntax is not executed; Android pipelines require an explicit `shell sh -c` command. Raw ADB steps refuse simulated replay. Exported tests run outside Vortex must set `VORTEX_ADB_SERIAL` themselves.

For the existing StockPilot read-only home smoke example:

```bash
npm run smoke:stockpilot -- --device YOUR_ADB_SERIAL
```

See [recording details](AUTOMATIC_RECORDING.md) and the [real-app acceptance checklist](ACCEPTANCE_20.md).

## Start with a real phone: details

After running `npm ci` in the repository root, check the connected device. The default `generated` folder uses the root runner.

```bash
adb devices -l
```

If you use an output project outside this checkout, or previously installed a runner directly in `generated`, run `npm install --save-dev --save-exact @mobilewright/test@1.6.0` in that project. Vortex uses the nearest installed runner.

Start Vortex with your app package and a serial reported as `device` by ADB.

```bash
npm start -- --out generated --pkg com.example.yourapp --device YOUR_ADB_SERIAL --tree-source mobilecli
```

Open **http://localhost:4700**. On the phone, accept the debugging authorization prompt if it appears. If Vortex is already running, reuse its window; a duplicate start reports the occupied port without stopping the existing recorder.

If Mobilecli reports a different device ID, find it and supply it separately:

```bash
node node_modules/mobilecli/index.js devices --platform android
npm start -- --out generated --pkg com.example.yourapp --device YOUR_ADB_SERIAL --mobilecli-device YOUR_MOBILECLI_ID --tree-source mobilecli
```

ADB commands continue to target the transport serial. The PowerShell launcher also supports `-Device` and `-MobilecliDevice`.

## All start options

| Option | Environment variable | Default / purpose |
| --- | --- | --- |
| `--out` | `OUT_DIR` | `generated`; output/replay project |
| `--pkg` | `PKG` | `com.yourname.tradehub`; app package |
| `--device` | `DEVICE` | ADB serial; otherwise discover a single ready device |
| `--mobilecli-device` | `MOBILECLI_DEVICE` | Mobilecli ID when it differs from the serial |
| `--port` | `PORT` | `4700` |
| `--state-dir` | `VORTEX_STATE_DIR` | `.vortex`; drafts, receipts and run state |
| `--tree-source` | `TREE_SOURCE` | `auto`; use `mobilecli` for WebView workflows |
| `--tree-cmd` | `TREE_CMD` | `mobilecli dump ui`; custom commands disable DOM inspection/live actions |
| `--no-open` | — | Do not open the browser automatically |
| `--mock` | — | Use simulated devices and sample screens |

A failed installed Mobilecli request does not start competing uiautomator instrumentation. Explicit `--tree-source uiautomator` remains a native-only option when no other automation owner is active.
