# Changelog

## Unreleased

- **Clearer windows**: every window has its title and main button in view, also on a small laptop, and the text is easier to read. A failed run shows the reason first and the technical part last. **Tests** shows the last result of each saved test. **Web page inside the app** asks three questions in order. Recording and generated tests are unchanged.
- The README is now a short start for testers. Every feature is in the new [guide](docs/GUIDE.md), and the checks and the Windows ZIP are in [Work on Vortex itself](docs/DEVELOPMENT.md).
- **MCP server (phase 1)**: use Vortex from Claude Code, Codex or Gemini CLI. The AI can lock a phone, look, do one action at a time, ask you to record, and write and run tests. Risky actions wait for your click, and private data is hidden. Vortex itself calls no AI service there. Run `npm install` after updating. See [docs/MCP.md](docs/MCP.md).
- **MCP server (phase 2, evidence)**: `do_action` watches the screen until it stands still and reports blank screens, endless loading and jumping content. New tools `check_screen`, `compare_screens` and `set_condition`. The phone is always brought back to how it was.
- **MCP server (phase 3, smart locators)**: `get_locators` ranks every way to find a control, with a confidence. `do_action` takes a locator with fallbacks and says when it used one. Taps on a point are guarded before and checked after. Tests written through the MCP server have a fallback locator and report it in the result. The AI can also write steps itself. Tests from the recorder window keep the same code.
- **MCP server (phase 4, strict verification)**: `verify_test` answers VERIFIED only after three passes from a clean start, a failure with a wrong expected value, a real check and pictures. Otherwise FLAKY, WEAK CHECK, POSSIBLE APP BUG or COULD NOT RUN, with the reason. Tests written through the MCP server take a picture of the result.
- **MCP server (phase 5, memory)**: business rules, past bugs, flaky tests and a map of the screens in files next to the tests. Rules and bugs get in only when the person allows the exact words. `suggest_cases` lists the elements, inputs and states that no test covers, and similar past bugs. A check that names "business rules" must name a rule that exists.
- From the first run on a real phone (moto g32): offline works on phones with two SIM slots, and falls back to flight mode and says so; mobile data that was off stays off; an incoming SMS is no longer taken for sending one. A tap on a control behind the open keyboard is refused, because it would press a key; the keys are no longer read as cut-off letters.
- **MCP server (phase 6)**: tested setup steps for Claude Code, Codex and Gemini CLI in the README, and a [benchmark](docs/BENCHMARK_STOCKPILOT.md) with 20 planted bugs in the StockPilot demo app. The last of six runs found all 20 without a false alarm; Vortex was corrected with the same bugs in between, so read the limits on that page.
- **Fake server answers:** on a laptop-sized window the list of requests was hidden, so that none could be chosen. It is visible now.
- **Safety:** a tap or typing on a harmless control that lies under another button, such as "Buy now" in a bar at the bottom, now asks the person first.
- Content that jumps after `do_action` has finished watching, such as a late notice, is reported at the next look.
- `do_action` says when a window of another app, such as Google's question to save a password, lies over your app.
- Fix a rare fault on Linux: Vortex could leave its own Mobilecli helper running, and then did not end.
- Reading the screen waits for up to a second when Android shows no controls for a moment, for example while a dialog opens. Before, it failed at once.
- Fix dialogs and sheets of React Native apps: Vortex showed no controls while one was open, in the recorder and in the MCP server.
- `check_screen` no longer reports drawers, swipe buttons, number badges and headings, and `do_action` waits for the first picture of an app that starts slowly.
- Fix reading the screen of an Android emulator: Mobilecli knows it by the name of its virtual device.
- **Fake a server answer**: record what the app shows without internet, with a server error, with your own answer or with a slow server. It works on the phone while recording and in the test (MobileWright 1.6 `device.route()`). Vortex can list what the app asks its server, so you can pick a request. Needs a debug build of the app; not for WebView pages. See [the guide](docs/GUIDE.md#fake-server-answers). Tests without these steps keep the same code.
- **A saved test is never replaced without asking.** Saving a recording under the name of another saved test, for example the default "recorded flow", now asks first. Before, the older test was replaced.
- **Enter** in "Type into it" types the text on the phone. Before, it cancelled and the text was lost.
- **Test data** is a table: choose which values change, then add one row for each test. The JSON is still there under **Edit as JSON**.
- **Results** opens the newest run. In **Tests**, the running test and its result are at the top, and the log closes when the result explains itself.
- Suggested checks no longer show the same sentence twice, and controls without a name are shown as "Text field" instead of "EditText". Generated tests are unchanged.
- **Launch values**: start the app with values such as `env=staging`, while recording and in every test run. See [the guide](docs/GUIDE.md#launch-values). Tests without launch values keep the same code.
- Upgrade the replay and development runner to `@mobilewright/test@1.6.0` (Mobilecli 1.0.32, Playwright 1.66.1). It fixes `getByWebView()` on pages with a title and on screens with two web views, and keeps TalkBack running during a test. Run `npm ci` after updating, and install the same version in output projects outside this folder.
- **Fix this step** after a failed run, and in Results: opens the saved test at the step that failed and marks it.
- **Things to check** has a **Go to step** button, finds popups and permission questions (with **Skip if not shown** as one click), and says when a test has no checks.
- **Skip if not shown** for popups: tick it on a tap, and the test waits up to 3 seconds for the control, then goes on without the step.
- **Suggest better locator** for one step: up to three locators, each tested on the phone. Vortex's own rules come first. AI help (Groq, Claude Code or Codex) is off by default and set in `.env`; see [the guide](docs/GUIDE.md#suggest-better-locator).
- Say why a test failed using the phone's own log: app crashes, an app that stopped responding, a permission popup, the home screen or another app in front. **Copy bug report** copies the steps, expected and actual result, crash lines and device details.
- Save a screenshot of the failing step. Reports had none with the current MobileWright, and its own screenshot is taken after the test has closed the app. Save an existing test again to get this.
- Suggest the next step while recording: up to three likely steps, learned from the saved tests of the same app and read from the current screen. Choose one with a click or the **1**, **2** and **3** keys. It works offline and can be turned off in **Test settings**.
- Redesign the Record screen: the phone on the left, what the chosen control offers in the middle, and the test on the right. The page is now light. **Choose** (blue) never touches the phone; **Tap live** (yellow) taps and records every click. Less-used tools moved to the two **More** menus and **Test settings**.
- Show steps as plain sentences, with **Steps** and **Code** views. New steps go to a dashed line that **+** moves anywhere in the test.
- Build If and Repeat with small forms instead of prompts. Blocks are always closed, and deleting, moving, duplicating or unwrapping one keeps it whole. This replaces the **Logic ▾** menu described below; saved tests and generated code are unchanged.
- Undo up to 100 changes to the steps, including edits, moves, deletes and **Remove all steps**. Marking text as secret clears that history.
- **Run test** saves the test when it has changed, then runs it.
- Return to the chosen tap style after **Tap keyboard keys by position**. It used to keep recording every later tap by position.

- Add **Logic ▾** to the recorder: If / Else if / Else / End, Repeat N times, Repeat while / until with a pass limit, Exit loop, and Fail with message. Conditions check a recorded control (visible, enabled, checked, selected, text, contains, count) and wait up to the chosen time. A missing control counts as false.
- Indent steps inside blocks, wrap existing steps in a block by number range, and edit counts, limits, waits and messages in the step editor. Recording review and saving reject unclosed blocks, an Else outside an If, and an Exit loop outside a Repeat.
- Export logic as nested `if` / `for` blocks in Plain and POM. A loop that reaches its pass limit fails with the step number and the condition. Step comments stay inside branches, so benchmark timing still works.

- Fit the phone, the control inspector and the recording in one window. The phone frame is blue when a click only inspects and amber when it acts on the phone.
- Make step cards shorter: less-used settings are under **Options**, which opens by itself when a new step has suggested checks.
- Rank locators faster on large screens, with the same results, and call the Mobilecli program directly instead of through its Node launcher.
- Keep the inspected control selected when the window is resized, and wait for the recorder to finish starting instead of showing an error.

- Turn recorded screen times over 3 seconds into wait limits in Plain and POM exports: three times the recorded time, from 10 to 30 seconds, kept until the next element action. Those tests also call `test.slow()` so the longer waits fit in the test limit. Save a case again to get the limits.
- Close the app before the first launch in every generated test. Launching an app that was already open kept its old screen, so a replay could start in the wrong place.
- Pin the replay and development runner to `@mobilewright/test@1.3.0`, which brings Mobilecli 1.0.29. CI uses the same lockfile as local development.

- Decode PNG screenshots with per-filter loops and no RGBA copy, compare each screenshot only once when measuring screen change, and reuse downscaled search images across template scales in the visual matcher. Match results are unchanged.
- Reuse a successful Mobilecli device-id lookup for 15 seconds, so repeated runs and benchmark iterations skip a Node process launch. Failures and mismatches are never cached.

## 6.0.0-beta.1 — 2026-12-03

- Start a blank recording with **New file**, keep the current module and export settings, and recover the named draft after a reload. The first save protects existing project cases and legacy test files.

- Bind recorded inputs and text, contains or count assertions to columns in named data rows. Save, reopen and replay the same flow as a separate test per row in Plain and POM exports.
- Validate row names, columns and value types before saving. Sensitive columns store environment references, and generated suites check them before running the first row.
- Show scenario names, individual attempt results and the failed recorded step in run results and exported reports. Count passes on retry separately and associate screenshots with the test that produced them.

- Upgrade the replay runner to `@mobilewright/test@0.0.73`. Plain and POM exports mask sensitive native and WebView fill values in MobileWright step titles.

## 5.0.0-beta.2 — 2026-11-24

- Record and replay local screenshot targets in Plain and POM when a WebView exposes only a container.
- Require a unique visual match in consecutive frames before tapping. Ambiguous or moving targets stop the step.
- Find icon-only labeled DOM controls and scope repeated actions to unique product or item keys when available.
- Add a handoff from the WebView inspector to visual tap mode and use the replay matcher in the visual preview.

## 5.0.0-beta.1 — 2026-11-16

Local beta build focused on live WebView recording. Hardware and Windows execution acceptance remain pending.

- Added explicit Run & record for WebView tap, input replacement and clear, while retaining Add step only and replay assertions.
- Added synchronous page/element/visibility/coverage checks before one DOM dispatch, using the same click and native-value-setter primitives as MobileWright 0.0.69.
- Added persistent sanitized action receipts and recovery, request-ID deduplication, app/device checks and explicit handling of unknown outcomes. Completed actions survive capture failure without a second dispatch.
- Added an owned loopback Mobilecli JSON-RPC front end so live values are sent in request bodies rather than CLI arguments. Only the owned front end is stopped on shutdown.
- Added separate live sensitive-value and replay environment-reference controls, duplicate-step protection and regression coverage for interrupted responses, double clicks, DOM preconditions and Plain/POM replay.

## 4.0.0-beta.1 — 2026-11-16

Local beta build; publication and physical-device acceptance remain pending.

- Added explicit WebView page discovery and selection through the existing Mobilecli daemon.
- Added a separate searchable DOM inspector with real CSS match counts, locator alternatives, state and bounds in CSS pixels. Positional selectors and scan limits are visible.
- Added record-only tap, type, clear and assertion controls, with element revalidation and stale-snapshot rejection. Input values are not collected and password steps require environment-variable references.
- Added conservative native-to-WebView mapping and Plain/POM page-identity checks. New page references omit URL credentials, queries and fragments.
- Retained MobileWright 0.0.69 and the earlier device connection/recovery work. Frames, shadow DOM and live execution from the DOM panel are outside this beta.

## Earlier development — device connection and recovery

- Target MobileWright 0.0.69 in runner setup, generated-code metadata and CI. Adapt the simulated driver to the new replace-text `fill()` contract while retaining append-only Quick type behavior.
- Add device selection and recovery without restarting the recorder, with explicit Mobilecli alias selection, state-specific guidance, and stale-screen invalidation.
- Add validated, already-paired Wi-Fi ADB connection addresses. Connecting does not silently change the selected phone; simulated mode refuses hardware connection commands.
- Add unit and browser/API regression checks for device transitions, text replacement, endpoint validation and preserved selection on disconnect. Real hardware acceptance remains pending.

## 2.0.0-beta.1 — 2026-11-04

MobileWright 2.0 beta. Physical-device unattended CRUD acceptance remains pending.

- Added an ADB panel with common presets, custom command/JSON argument parsing, Run only, Add to script, Run & record, command copying, output and binary downloads.
- Added 1–300 second command timeouts and editing of saved ADB argument arrays and timeouts.
- Added Plain/POM ADB helpers using the runtime-selected transport serial, protected sensitive arguments and an explicit refusal to contact hardware from simulated replay.
- Added whole-value Quick type and keypad coordinate shortcuts; native autocomplete input classes are recognized across browser, server and locator generation.
- Added screenshot-only previews which avoid tree lookup and invalidate previous hit targets. Quick type defaults to a preview. Full capture screenshots are taken after hierarchy lookup completes.
- Added Inspect copy-on-selection and copies of IDs, text, class, details, coordinates, ADB taps and MobileWright tap statements.
- Added current-file, entry-script and all-generated-files copying with fresh generation and a clipboard fallback.
- Included a read-only StockPilot smoke example, its launcher and a 20-scenario acceptance checklist.
- Added `--mobilecli-device` and PowerShell device parameters so emulator aliases do not require a custom shell tree command.
- Retained the v1 editor, draft recovery, guarded coordinate fallback, package binding and explicit assertion selection.

No DOM acquisition or CSS/XPath discovery was added. This beta does not claim completion of the live ten-cycle Add/Edit/Delete gate or a 500-case application regression suite.

## 1.0.0-rc.1 — 2026-11-03

MobileWright v1 feature release candidate. Stable acceptance on physical devices remains pending.

- Added recording edits, move/duplicate controls, and insertion of explicit before/after assertions.
- Added overlapping-control selection and filtering of explicitly invisible pointer targets.
- Made suggested assertions opt-in and added structural coordinate/locator review.
- Added browser/server draft recovery with app/device metadata, secret stripping and stale-tab conflict protection.
- Added Fast/Stable capture policies and measured action/capture/total timings.
- Prevented coordinate fallback after a delivered locator-tap error; Plain/POM coordinate actions verify recorded screen dimensions.
- Avoided duplicate startup launch and duplicate successful final close in Plain/POM, retaining cleanup on failure.
- Bound replay metadata to saved app packages and rejected mixed-app batches and unresolved edited-output conflicts.
- Added unit, API and full browser recording/edit/recovery/save/replay coverage. These checks use simulated devices and the real MobileWright runner.

## 0.8.0-beta.1 — 2026-11-02

MobileWright-only beta for supervised recording and replay. This is a prerelease, not the stable v1.0 acceptance milestone.

- Retired the active Appium runtime, inspector, Python generator, routes and setup requirements.
- Kept MobileWright Plain/POM/Both exports, saved projects, replay, reports, benchmarks and device tools.
- Added a searchable snapshot inspector with locator alternatives, highlighted matches, bounds and pixel/percentage coordinates.
- Added position-based class locators for empty editable controls and an accessible in-page Type form.
- Protected stale captures, device leases and run preparation; simulated device IDs cannot select a physical phone.
- Kept the selected app package when inspecting another foreground app; added an actionable Maestro-conflict message.
- Preserved existing generated user tests and hand edits.

Known limitations: overlapping foreground/background hierarchy nodes can produce the wrong click locator; suggested checks can target background controls; generated recordings may need launch/cleanup/check refinement. Coordinate mode is an explicit workaround, not a guarantee of unattended replay. Locked phones, usage overlays and competing automation sessions can block a flow. DOM/CSS/XPath discovery is not available in the current inspector.

Real-device evidence: a manually optimized IndiaMART first-product price flow passed in 52.0 s and 45.7 s, including save, reopen and exact-price assertion. Another replay was blocked by a daily-usage overlay. The generated Add/Edit/Delete lifecycle has not yet passed the proposed ten-cycle release gate. Device captures, reports and live account recordings are excluded from source and release assets.

Earlier entries below describe historical versions, including features retired from this beta.

## 0.7.0 — Milestone 6 (performance analyzer, benchmarks, simpler UI, Windows distribution)

Added
- Performance analyzer: a saved case runs repeatedly in Appium Python and MobileWright with identical steps and checks
  (instrumented copy verified byte for byte against the saved Plain test), app restarted between runs, alternating
  order, warm-up runs. Phases: end to end, recorded steps, actions, check/wait steps, WebView switch, per step,
  Appium session creation and cleanup, MobileWright preamble; Appium probes for warm server reuse, device discovery,
  session creation, page source, contexts, locator resolution, session delete, and opt-in server cold start.
  Medians, min/max, stdev, variation; comparisons only with 5+ passing runs and a difference above 5 % and above
  2 x MAD. Build type (debug/release) and device in every report; simulated runs flagged.
  HTML/JSON export, **Tools › Benchmarks** dialog, `npm run bench` CLI.
- Setup check (`npm run doctor`, **Tools › Setup check**, guide bar): Node, adb, phone, Appium, UiAutomator2,
  ANDROID_HOME, Java, Python packages, MobileWright, Chromedriver; read-only, with the fix for each. Works on Node 20
  too (then it only checks Node and adb).
- Simpler UI: 3-step guide bar (Connect / Record / Save & run) with next-step hints and a Run button for the last saved
  case; *Run now* buttons after saving; primary actions visible and the rest under More; Tools menu; keyboard shortcuts
  and a help dialog; an empty state that explains how to start.
- Windows: `start-vortex.cmd` (double-click), `start-vortex.ps1`, `vortex.config.example.cmd`; `npm run package:windows`
  builds a self-contained zip (no `npm install` needed) with a SHA-256 file.
- pytest plugin: teardown timing. Runners: `record: false` keeps benchmark runs out of the run history.

Changed
- Header buttons *Appium Inspector* and *Devices* moved into **Tools ▾**; *Save debug snapshot* too. Nothing was removed.

Tests: 5 unit tests, 4 integration tests (95 unit, 35 integration in total).

## 0.6.0 — Milestone 5 (interactions, assertion intelligence, reports, failure diagnostics, safe cleanup)

Added
- Interactions: clear text, wait until enabled, hide keyboard, launch app, close app, open deep link, check the current
  screen (activity), screenshot checkpoint. Recorded from *Clear text* and the new **More ▾** menu, generated in all four
  variants. MobileWright 0.0.66 has no hide-keyboard or activity API: those steps are validation errors there.
- Deep links and package names are validated before reaching `adb shell`.
- Suggestion ranking: state changes first, stable ids above labels and text, dynamic exact-text checks become visibility
  checks with the reason shown, duplicates merged, at most six.
- Execution reports for every run: device, Android version, build type and app version, timings including session
  startup, results, failing step, diagnosis, failure screenshot, hierarchy, WebView DOM, checkpoints, log, retry chain.
  **Reports** dialog with filters; self-contained HTML and JSON exports; both also written to the run folder.
- Secret masking for reports and run output (values of `VORTEX_SECRET_*`, `*PASSWORD*`, `*TOKEN*`, `*SECRET*`, `*OTP*`,
  `*API_KEY*` variables).
- Failure diagnostics: 14 causes with a next step each, matched on the real messages of pytest/Selenium and MobileWright.
- Retries (0–3) for automation failures; each attempt keeps its own report.
- Run journal and recovery: runs interrupted by a recorder crash are stopped (identity-verified), their sessions closed
  when possible, and recorded as *interrupted*.
- Python: failure DOM capture in WebView blocks; the plugin records session startup time and the foreground app at failure.

Fixed (found by the new tests)
- The generated activity check contained a NUL byte, which Python refuses to load.
- Diagnosis matched text inside Selenium's own source printed in pytest tracebacks; only `E` lines count now.
- The report detail view returned unmasked error details (exports were masked); records are now masked when loaded.

Tests: 6 unit tests, 4 integration tests (90 unit, 31 integration in total).

## 0.5.0 — Milestone 4 (WebView inspection, CSS locators, context switching, visual fallback)

Added
- WebView diagnostics: read-only adb and session checks.
  - Categories: debugging disabled, not active, not detected, incompatible Chromedriver, incorrect context,
    unsupported implementation, missing DOM access, device transport, unknown. Each comes with evidence and next steps.
  - The CPU architecture is never used as an explanation.
- Appium Inspector WebView mode:
  - contexts and pages, switching context, multiple WebViews;
  - read-only DOM snapshot including same-origin iframes, with element highlight mapped to screen pixels;
  - CSS/XPath candidates verified in the live WebView, with explained scores;
  - selector search per document or iframe;
  - recording tap, type and checks through a verified selector;
  - return to native after any failure.
- WebView steps in the recording model (context, WebView, page, iframe path). All four generators support them:
  - MobileWright: `getByWebView().page()` blocks and `<Page>WebPage` POM classes;
  - Python: `with webview(driver, frames=..., url=...)` blocks.
  - Steps MobileWright 0.0.66 cannot express (iframes, selected, long-press in web) are validation errors.
- Chromedriver executable/folder in Server settings, passed to the Inspector and to pytest runs. Automatic downloads
  are never enabled.
- Visual fallback:
  - template matching (greyscale ZNCC, coarse-to-fine, scales 0.8 to 1.25, region of interest, colour check,
    ambiguity check) with confidence and limitations;
  - *Find on screen* with confirmed reposition;
  - a no-screen-change warning after taps.
- Synthetic WebView screen (Market Insights) on the sample app, for the mock device, the simulated Appium (WebView served
  by a real headless Chromium) and the fake MobileWright driver.
- 6 unit tests and 4 integration tests. Measured timings are in docs/WEBVIEW_AND_VISUAL.md.

Changed
- Native generation is unchanged. Recordings from 0.4 open unchanged (missing context = native).


## 0.4.0 — Milestone 3 (shared recording model, Plain/POM/Both, both frameworks)

Added
- Recording model v1 (`recording.json`): every output is generated from it. Older step lists open through a versioned
  migration, and files from a newer version are refused.
- Framework choice MobileWright / Appium Python / both. Mode choice Plain / POM / Both, with an explicit run target in
  Both mode. The other entry file gets a name the runners do not discover.
- POM generators for both frameworks: one page class per screen, each locator once, one method per action used, fixtures,
  and a data file. Checks after an action are placed on the page that follows it.
- Project layout `<out>/<module>/<case>/` with `vortex-manifest.json` (SHA-256 per file). A hand-edited file is never
  replaced silently: the new version is written as `.vortex-new` for review. Stale generated files are cleaned up, previous
  recordings are kept in history, and every write is atomic and path-checked.
- MobileWright runner (the project's own `mobilewright test`, telemetry off). It writes a per-run wrapper config that
  reuses your config, produces structured results from the JSON report, maps failures to the recorded step, and
  supports cancel, timeout and the device lock. Runs can cover one test, a module or everything.
- Appium runs can cover several files, POM tests and Both-mode alt files. Run reports go into the case folder, and the
  history covers both engines.
- Pages are named after the foreground activity and can be renamed per step. Sensitive input is never stored and is read
  from `VORTEX_SECRET_*` at run time. Project & runs can reopen a saved recording.
- Fake MobileWright driver over the sample screens (tests and `--mock`). 10 unit tests and 10 integration tests;
  generated TypeScript is type-checked against the real @mobilewright/test 0.0.66.

Changed (intentional, versioned)
- MobileWright output format v2 for Plain and POM. `.nth()` now counts exact matches, checks use the retrying
  matchers, coordinate long-press and double-tap are supported, and Type or Scroll-to without a locator is now a
  validation error. See docs/PROJECTS_AND_MODES.md. The v0.1 single-file format is unchanged and still available.
- Runs panel renamed *Project & runs*.

Unchanged
- Recording, locator ranking, suggestions, the v0.1 MobileWright generator, and Appium Python Plain output for the same steps.


## 0.3.0 — Milestone 2 (Appium engine)

Added
- Appium Python (pytest) output from the same recording, with validation errors instead of placeholders.
- Saving Python tests never replaces a different existing file without asking.
- Runs panel: run saved tests only, live output, cancel, timeout, pass/fail/error/no-tests classification from pytest exit
  code plus JUnit, failing step, failure screenshot and page source, session cleanup, run history.
- Appium Inspector: UiAutomator2 session, native hierarchy and properties, locator candidates verified on the device
  with explained scores, copyable Python and MobileWright code.
- Device lock: the recorder, the Inspector and a test run never drive the same phone at once.
- Simulated UiAutomator2 server (`npm run mock-appium`) for tests and demos without a phone.
- requirements-appium.txt; docs/APPIUM_ENGINE.md; 20 unit and 8 end-to-end tests.

Changed
- Recorded steps keep framework-neutral locator details; swipes keep their start and end points.
  MobileWright output is byte-identical to 0.2.0.

## 0.2.0 — Milestone 1 (Vortex Android Recorder)

Added
- Appium Server Manager: Start Server, Connect Existing, Disconnect, Stop Owned Server, Restart Owned Server,
  Clean Up Vortex Sessions; ownership by PID + start time + command line; active-run protection; crash recovery;
  keep-warm and stop-on-exit settings; Appium log viewer with secret masking.
- Devices panel: adb device list (USB / emulator / Wi-Fi, unauthorized, offline) and device details including
  Android version, screen, density and CPU ABIs.
- Disconnected-phone banner and automatic browser-side saving of unsaved steps with Restore/Discard.
- BASELINE_AUDIT.md, docs/ARCHITECTURE.md, docs/SERVER_MANAGER.md.
- 48 unit tests, 5 integration tests against a real Appium server, `npm run typecheck`.

Changed
- Every request must be addressed to localhost; state-changing requests must come from the recorder page and be JSON
  (blocks other websites from driving the local API).
- Renamed to Vortex Android Recorder (UI title, package name, log prefix). Recording and generated MobileWright code are unchanged.
- README: company-specific paths replaced with generic examples.
