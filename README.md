# Vortex Android Recorder

**Use your app, and Vortex writes the test.** Vortex shows your Android phone in the browser. You click, it records each step in plain words, and it writes a TypeScript test that runs with [MobileWright](https://www.npmjs.com/package/@mobilewright/test). You need no code for this, and it works without an account.

[![Watch the complete tutorial on YouTube](docs/images/tutorial.jpg)](https://youtu.be/wPxWzlIXK7k)

**[Watch the complete tutorial](https://youtu.be/wPxWzlIXK7k)**: 34 minutes, every feature, with chapters.

![The Record screen: the phone on the left, what to do with a control in the middle, and the test as plain sentences on the right](docs/images/record-screen.png)

Version 6.0.0-beta.1, with MobileWright 1.6.0. What is new: [CHANGELOG](CHANGELOG.md).

## Try it without a phone

You need [Node.js](https://nodejs.org) 22.18 or newer (24 is best) and Git. Run these one at a time; on Windows, use Git Bash.

```bash
git clone https://github.com/panigrahi-shubham/Vortex-Android-CodeGen.git
```
```bash
cd Vortex-Android-CodeGen
```
```bash
npm ci
```
```bash
npm run mock
```

Open **http://localhost:4700**. You see a practice phone with sample screens. Recording, saving and running tests all work there, but a result says nothing about a real phone.

To stop Vortex, press `Ctrl+C` in the terminal.

## Use your own phone or emulator

1. Install the Android [platform-tools](https://developer.android.com/tools/releases/platform-tools) and add the folder to your `PATH`.
2. On the phone, turn on **Developer options**, then **USB debugging**. Connect the cable and accept the question on the phone. An emulator only has to be running.
3. Check that everything is ready:

   ```bash
   npm run doctor
   ```

4. Find the serial of your phone. It is the first word in the line:

   ```bash
   adb devices
   ```

5. Start Vortex with your app and your phone:

   ```bash
   npm start -- --pkg com.example.yourapp --device YOUR_SERIAL
   ```

6. Open **http://localhost:4700**.

**You do not know the name of your app's package?** Open the app on the phone, then run this. The name stands before the `/`.

```bash
adb -s YOUR_SERIAL shell dumpsys window | grep mCurrentFocus
```

On Windows you can also double-click `start-vortex.cmd`. To give it your app and phone, copy `vortex.config.example.cmd` to `vortex.config.cmd` and edit the copy.

## Your first test

1. Type a name for the test at the top.
2. Click a control on the phone, then choose **Tap it** or **Type into it**. The phone does it, and the step is added.
3. Click a text that proves the app did the right thing, then choose **Its text is …** under **Check**. A test without a check proves very little.
4. Press **Run test**. Vortex saves the test and runs it from the start.

Is it quicker to just use the app? Switch to **Tap live** above the phone: every click becomes a step.

## When a test fails

Vortex says at which step it stopped, the likely cause, and what it expected and found. **Fix this step** opens that step. **Copy bug report** copies the steps, the results and the phone details for your bug tracker.

![A failed test: the step, the likely cause, the expected text and the text on the phone](docs/images/why-failed.png)

## What it can do

| You want to | In Vortex | More |
| --- | --- | --- |
| Get past a popup that only comes sometimes | **Skip if not shown** on a tap | [Guide](docs/GUIDE.md#skip-if-not-shown) |
| Do steps only in some cases, or repeat them | **Do steps only if…**, **Repeat steps while…** | [Guide](docs/GUIDE.md#if-and-repeat) |
| Run one test with many values | **Test settings**, then **Test data** | [Guide](docs/GUIDE.md#named-test-scenarios) |
| See the app without internet, or with a broken server | **More** under the phone, then **Fake a server answer** | [Guide](docs/GUIDE.md#fake-server-answers) |
| Start the app with settings such as `env=staging` | **Test settings**, then **Launch values** | [Guide](docs/GUIDE.md#launch-values) |
| Test a web page inside the app | **More** at the top, then **Web page inside the app** | [Guide](docs/GUIDE.md#web-pages-inside-the-app-webview) |
| Find a control in a steadier way | **Suggest better locator** on a step | [Guide](docs/GUIDE.md#suggest-better-locator) |
| Record faster | **Probably next** guesses your next step | [Guide](docs/GUIDE.md#suggested-next-steps) |
| Connect over Wi-Fi | **More** at the top, then **Devices and Wi-Fi connection** | [Guide](docs/GUIDE.md#phones-typing-and-adb-commands) |
| Look at all results, or send a report | **Results**, then **Export HTML** | [Reports](docs/REPORTS_AND_DIAGNOSTICS.md) |
| Measure how fast a test is | **More** at the top, then **Speed benchmarks** | [Benchmarks](docs/BENCHMARKS.md) |
| Get plain code or page objects | **Test settings** | [Guide](docs/GUIDE.md#save-export-and-replay) |

Your tests are ordinary files in the `generated` folder, one folder for each test. Files that you changed by hand are never replaced without asking.

## Let an AI program use your phone

Do you already use Claude Code, Codex or Gemini CLI? It can look at your phone through Vortex, do one action at a time, ask you to record something, and write and check tests. Risky actions, such as paying or sending a message, wait for your click. Vortex itself calls no AI service for this.

Run the two lines for your program in the Vortex folder, in Git Bash. On Linux and macOS, write `$(pwd)` instead of `$(pwd -W)`.

**Claude Code**

```bash
claude mcp add --scope user --transport stdio vortex -- node "$(pwd -W)/src/mcp/start.js"
```
```bash
claude mcp list
```

**Codex**

```bash
codex mcp add vortex -- node "$(pwd -W)/src/mcp/start.js"
```
```bash
codex mcp list
```

**Gemini CLI**

```bash
gemini mcp add -s user vortex node "$(pwd -W)/src/mcp/start.js"
```
```bash
gemini mcp list
```

Then start the program and ask, for example: *"Use Vortex. List my phones, lock mine for the app com.example.yourapp and tell me what is on the screen."*

If the list says "Not checked" or "Disconnected", start `claude` or `gemini` once in that folder and accept the question about trust. The tools, the safety rules and the limits are in [docs/MCP.md](docs/MCP.md). A test with 20 planted bugs, with all its runs and limits, is in [docs/BENCHMARK_STOCKPILOT.md](docs/BENCHMARK_STOCKPILOT.md).

## Something does not work

| You see | Do this |
| --- | --- |
| `adb is not on PATH` | Add the platform-tools folder to `PATH`, then open a new terminal. |
| The phone is `unauthorized` | Unlock the phone and accept the question about USB debugging. |
| No phone in the list | Try another cable or USB port, and check that USB debugging is on. |
| "recorder is already running" | Use the window that is open, or stop the other Vortex with `Ctrl+C`. |
| The picture is old | Press **Refresh** under the phone. Vortex does not see what you do by hand on the phone. |
| A web page shows no elements | The app must allow WebView debugging, usually in a debug build. If not, use **Use visual taps**. |
| A phone has two different IDs | See [Start with a real phone: details](docs/GUIDE.md#start-with-a-real-phone-details). |

**More** at the top, then **Setup check**, tests the whole setup and says how to repair each part.

## Private data

- The recorder keeps your recordings, screenshots and results on your computer. AI help for **Suggest better locator** can send a part of the screen to a service. It is off until you turn it on in `.env`.
- An AI program that you connect sees the screens of your app, and sends them to its own provider. Vortex hides phone numbers, codes, e-mail addresses and tokens that it recognises, but use test accounts only.
- Mark passwords as **sensitive**. The test then reads them from a variable, and they are not written into the files.
- Screenshots and reports show what was on the screen. Look at them before you send them.

## More

- [Guide](docs/GUIDE.md): every feature with its limits, and all start options
- [Projects and modes](docs/PROJECTS_AND_MODES.md): which files Vortex writes
- [Work on Vortex itself](docs/DEVELOPMENT.md): run the checks, build the Windows ZIP
- [Architecture](docs/ARCHITECTURE.md)
- [Vortex Web Recorder](https://github.com/panigrahi-shubham/Vortext_Web_Recorder): the same idea for websites, with Playwright

## Licence

[MIT](LICENSE): free to use, change and share, also at work. It comes without a warranty. The packages that Vortex installs have their own licences.
