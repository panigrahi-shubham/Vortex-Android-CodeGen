# Work on Vortex itself

How the parts fit together is in [Architecture](ARCHITECTURE.md).

## Run the checks

From the repository root:

```bash
npm test
npm run typecheck
npm run doctor -- --out generated
```

For mock WebView inspection and the full integration suite, install Chromium from the repository root after `npm ci`.

```bash
node node_modules/playwright/cli.js install chromium
```

Linux may also need browser system dependencies; CI uses `install --with-deps chromium`.

**PowerShell:**

```powershell
$runnerProject = (Resolve-Path .).Path
$env:VORTEX_MOBILEWRIGHT_DIR = $runnerProject
$env:VORTEX_PLAYWRIGHT = $runnerProject
npm run test:integration
```

**Bash:**

```bash
export VORTEX_MOBILEWRIGHT_DIR="$PWD"
export VORTEX_PLAYWRIGHT="$PWD"
npm run test:integration
```

Keep these variables set when starting mock mode to use the WebView sample.

The browser tests use the practice phone. To check the MCP server on a real phone or emulator, install the StockPilot demo app there and run `VORTEX_ANDROID_SERIAL=YOUR_SERIAL npm run test:android`. Without a serial these checks are skipped, not passed.

GitHub runs the checks on Linux and Windows. The real-Android check runs there on an emulator, for pushes to the branch `mcp-server`. Older results are in the [V2 notes](V2_RELEASE.md), [V1 notes](V1_RELEASE.md) and [earlier beta notes](BETA_RELEASE.md).

## Build the Windows ZIP

```bash
npm run package:windows
```

Output:

```text
dist/vortex-android-recorder-6.0.0-beta.1-windows.zip
dist/vortex-android-recorder-6.0.0-beta.1-windows.zip.sha256
```

The ZIP includes the recorder, launchers, documentation and synthetic samples. Install Node.js and ADB, then run `npm ci` in the extracted folder to install the pinned replay runner. Building a ZIP or pushing this branch does not publish a GitHub release. The [published V2 archive](https://github.com/panigrahi-shubham/Vortex-Android-CodeGen/releases/tag/v2.0.0-beta.1) contains the earlier feature set.
