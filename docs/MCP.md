# Use Vortex from Claude Code, Codex or Gemini CLI

Vortex has an MCP server. An AI program that you already use can then look at your phone, do one action at a time, ask you to record a flow, and write and run MobileWright tests. The AI program thinks; **Vortex itself calls no AI service** through this server.

The tools give the AI evidence about how a screen looks and behaves, smart locators, strict verification, and a memory of rules and past bugs.

## Before you start

1. Install the new package, once: `npm install` in the Vortex folder.
2. Connect the phone and check it with `npm run doctor`.
3. Find the full path of `src/mcp/start.js`. In Git Bash, in the Vortex folder: `echo "$(pwd -W)/src/mcp/start.js"`

You do not have to start Vortex first. The MCP server uses a Vortex that is already running, or starts one. That one ends by itself when neither an AI nor a window uses it.

## Connect your AI program

Run the command for your program in the Vortex folder. On Linux and macOS, use `$(pwd)` instead of `$(pwd -W)`.

**Claude Code**

```bash
claude mcp add --scope user --transport stdio vortex -- node "$(pwd -W)/src/mcp/start.js"
claude mcp list
```

**Codex**

```bash
codex mcp add vortex -- node "$(pwd -W)/src/mcp/start.js"
codex mcp list
```

Codex stops a tool after 60 seconds unless you set another time. Vortex answers earlier: a longer run gives the AI a job number. For a slow phone, add `tool_timeout_sec = 120` under `[mcp_servers.vortex]` in `~/.codex/config.toml`.

**Gemini CLI**

```bash
gemini mcp add -s user vortex node "$(pwd -W)/src/mcp/start.js"
gemini mcp list
```

**If the list does not say "Connected":** the folder you are in is not trusted yet. Claude Code then says "Not checked", Gemini CLI says "Disconnected". Start `claude` or `gemini` in that folder, accept the question, and look again. `codex mcp list` only shows that the server is saved; Codex starts it with your first question.

To practise without a phone, add `--mock` at the end of the command. Results of the practice phone say nothing about a real phone.

| Option | Meaning |
| --- | --- |
| `--mock` | Practice phone with sample screens |
| `--port 4700` | Port of the Vortex window |
| `--device SERIAL` | Phone for the recorder window, when several are connected |
| `--no-start` | Only use a Vortex that is already running |

**What was tested**, on Linux on 31 December 2026 with the practice phone:

| Program | Version | Seen |
| --- | --- | --- |
| Claude Code | 2.1.358 | `claude mcp list` says "Connected" |
| Codex | 0.180.0 | Its app server started Vortex and listed all 21 tools |
| Gemini CLI | 0.74.1 | `gemini mcp list` says "Connected" |

The commands follow the documentation of each program on that day. The tools themselves are tested on an Android 14 emulator and partly on a Moto G32. **Not tested yet:** the three commands on Windows, and a full conversation with an AI, because the test computer has no accounts for these programs.

**A window of Google over the app:** on phones and emulators with Google Play, Google may ask to save the password after a sign-in. Vortex then says `window_in_front` and touches nothing but "back". In your own tests, sign in once by hand and choose "Never" or "Not now", or turn off the password service of the test phone in Android's settings.

## Try it

> Use Vortex. Lock my phone for the app com.stockpilot.b2b. I will show you the login. Record it, then write a test. The story says: after login, the seller sees "My Products".

The AI opens the Vortex window. Do the steps **on the phone picture in that window** and press **Done**. Touching the phone itself is not recorded.

## Tools

| Tool | What it does |
| --- | --- |
| `list_devices`, `lock_device`, `release_device` | One AI session per phone. The lock ends when the AI program closes, or after 45 seconds without a sign of life |
| `get_screen` | Picture, elements, current activity, and the web page inside the app when the app allows that |
| `do_action` | Tap, type, scroll, back or open the app, with a picture before and after. It watches the screen until it stands still and reports blank or black screens, loading that does not end and content that jumps, with times |
| `get_locators` | Every way to find one control again, best first, each with a confidence from 0 to 100, plus the fallback |
| `check_screen` | Finds overlapping, cut-off, crooked and missing controls, empty images, and controls hidden by the keyboard. Marks them in the picture |
| `compare_screens` | Compares two versions of a screen: native and WebView, or old and new build. Lists differences in texts, buttons, images and order |
| `set_condition` | Offline, slow network, background, app closed, locked, dark mode or large font. "normal" brings the phone back |
| `start_recording`, `stop_recording`, `get_recording` | Your flow as clean JSON steps |
| `get_logs` | Crashes and errors of the app since the last action |
| `generate_test` | Writes the test from a recording, or from steps that the AI writes. Every added check says where its expected result comes from: story, business rules, you, or "unconfirmed" |
| `run_test` | Runs the test and returns the result |
| `verify_test` | Proves with fixed rules that a test is worth something |
| `get_job` | The result of a run or a verification that takes longer |
| `suggest_cases` | What no saved test covers on a screen: elements, inputs, states, rules without a test, and similar past bugs |
| `read_memory` | Business rules, past bugs, flaky tests and the screens seen so far |
| `remember`, `forget` | Keeps or removes a business rule or a confirmed bug. You must allow the exact words |

## Evidence: what to know

- Times are measured from outside the app, one picture after another. They are exact to the gap between two pictures (`measured_every_ms`), so do not use them as a speed test.
- `check_screen` uses fixed rules about places and pixels. "yes" is measured; "maybe" needs a look at the picture. It can only call something **missing** when you or the story say what must be there.
- `compare_screens` keeps the first screen in `.vortex/agent/screens`, with private data hidden. When a web page gives no readable elements (usual in a release build), only the pictures are shown and it says so.
- **The phone is always brought back**: with "normal", when the AI releases the phone or closes, when Vortex stops, and after a crash the next time Vortex sees the phone. The Vortex window shows what is changed, with a button to undo it.
- Offline is refused when the phone is connected over Wi-Fi, because Vortex would lose it. Locking a phone with a PIN needs you beside it. Slow network on a real phone needs Android 13 or newer.

## Locators

- The order is: test id, accessibility label, visible text, relative position (its row, or the control next to it), and a point on the screen last. Values that look like data, such as an order number or a price, get less confidence.
- The confidence is a rule of thumb from 0 to 100, not a measurement.
- **A fallback is never silent.** `do_action` says `fallback_used`, a test run lists the steps, and Results shows "step(s) used the fallback locator". Correct the first locator then.
- Checks have no fallback: a check on the wrong control would say "passed" for the wrong thing.
- Two controls that match are never a match. Vortex stops instead of choosing one.
- A release build often hides the web page inside the app. Then a **guarded tap on a point** is possible: Vortex first compares the size of the screen, the controls and the picture around the point with what the AI saw. If anything differs, it does not tap. The AI must say what will be true afterwards (`expect`), and the answer says whether it happened.
- Tests that you save in the recorder window are written as before.

## Strict verification

`verify_test` runs the test and decides with fixed rules, not with AI.

| Answer | Meaning |
| --- | --- |
| **VERIFIED** | It passed 3 times in a row from a clean start, it failed when Vortex changed its main expected value on purpose, it checks a real result, and there is a picture of the result from every run |
| **FLAKY** | It passed and failed with the same app and the same steps, or it needed a retry |
| **WEAK CHECK** | It would also pass when the app is wrong: no check, only "something is visible", a value copied from the app that nobody confirmed, or a text that is there anyway |
| **POSSIBLE APP BUG** | The app does not show what the story, the rules or you say, twice in a row, or it crashed |
| **COULD NOT RUN** | The test stopped before its checks, or the phone or the setup had a problem |

- **Clean start**: before every run Vortex deletes the data of the app (sign-in, settings, cart). It asks you first, once for all runs. The test must then begin with the first start of the app. With `start: "restart"` the data stays, and the answer says so.
- The wrong expected value is written into a copy. Your test is not changed, and the copy is deleted afterwards.
- A test that a person edited by hand is not verified, because Vortex does not know its expected value any more.
- It takes 4 to 5 runs. The AI gets a job number and asks for the result.

## Memory

Vortex keeps four files for each app, next to your tests, in `.vortex-memory/<package name>/`. You can read them, change them by hand, and share them with your team.

| File | What is in it | Who writes it |
| --- | --- | --- |
| `business_rules.json` | What must be true, one sentence each | Only you: by hand, or by allowing what the AI proposes |
| `past_bugs.json` | Faults that you confirmed | Only you, the same way |
| `known_flaky.json` | Tests that passed and failed without a change, and whether they are stable again | `verify_test` |
| `screen_map.json` | Screens and controls that were seen | Vortex, while the AI looks at the app |

To add a rule by hand, put a line like this into the list `rules` of `business_rules.json`:

```json
{ "text": "Delivery is free from ₹10,000", "screen": "cart" }
```

- A check may take its expected value from the story, from a rule or from you. For a rule the AI must name one that is in the file. Vortex keeps that rule with the check, in the `recording.json` of the test.
- The screen map never holds the values that the app shows, so nobody can take them for right by mistake.
- Phone numbers, emails, codes and tokens are hidden before anything is written.
- `suggest_cases` finds gaps with fixed rules. The AI turns them into cases. "Similar" means the same screen or the same words, so look at what it offers.
- If your AI client may change files on your computer, it can also change these files. Vortex cannot stop that. Look at them now and then, or keep them in Git.

## What keeps you safe

- **Risky actions wait for you.** Paying, calling, messaging, deleting and posting need **Allow once** in the Vortex window, each time. So does a control without any name, a sideways swipe on a list row, and a test that contains such steps or whose files were changed after Vortex wrote them. The question names the row, and the approval holds for that row only. The rules look at the words on and around the control.
- **Private data is hidden** in texts, logs, recordings and pictures: phone numbers, one-time codes, emails, card numbers, tokens and passwords. Prices and quantities stay readable.
- **Only the app you locked is shown.** When another app is in front, the AI gets its package name and nothing else.
- **Web pages that Vortex cannot read are covered** in the picture. This is usual in a release build. You can allow them for one app with the checkbox in the Vortex window.
- Text from the app is marked as data, so that the AI does not take it as an instruction.
- Your unsaved steps are never removed without asking, and an existing test is not replaced unless you ask for it.
- Every `adb` command names the phone. Vortex never runs `adb kill-server`.

## What it cannot promise

- The risk rules are a safety net. An app can hide a payment behind a button called "Next". **Use a test account, and no real money.**
- Vortex cannot hide private text that is only in an image, in a notification that drops down over the app, or in keyboard suggestions. It does not hide people's names and addresses.
- Pictures of a finished test run are not given to the AI, because they are not checked for private data. You see them in **Results**.
- The generated test file holds what you typed, not the hidden version. Mark passwords as secret in the recorder. An AI program that can read your files can read that file too.
- An AI program with its own terminal can do things outside Vortex, for example run `adb` itself or call the Vortex window's address. Keep its permission questions switched on.
- Pictures and texts that are not hidden go to the company behind your AI program. Do not use it on an app or data for which that is not allowed.

## When something is wrong

| Message | What to do |
| --- | --- |
| An older Vortex is running | Close its terminal and start it again |
| Another program uses port 4700 | Add `--port 4710` to the command |
| Vortex is running in practice mode | Close it, or add `--mock` to the command |
| The Vortex window is not open | Open the address in the message, then ask the AI to go on |
| A package is missing | Run `npm install` in the Vortex folder |

If Vortex does not start, the reason is in `.vortex/agent/vortex.log`.
