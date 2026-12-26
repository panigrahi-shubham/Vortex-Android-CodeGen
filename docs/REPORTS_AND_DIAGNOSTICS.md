# Runs, reports and diagnostics

MobileWright execution uses the installed project runner. The per-run wrapper selects the device, files, output directory and reporters while preserving the project's configuration. A successful run requires a clean process exit and at least one passing test, on the first attempt or on retry, with zero failures. Empty, skipped, load-error, failed, timeout and cancelled results remain distinct.

Named scenario rows appear individually in the run details and HTML and JSON exports. A row that passes after a failed attempt is counted once under **passed on retry**. The run details show the attempts and the failed recorded step when the runner supplies a matching stack frame. A Vortex retry of the entire run creates a separate report.

Tests streams bounded log output and shows result history. Reports include tests, recorded step evidence where available, failure messages, screenshots/attachments and cleanup results. Self-contained HTML and JSON exports apply secret masking. Only files inside the report directory can be served. Old formats may remain readable as historical data; only MobileWright runs are offered by the active API.

Diagnosis rules inspect error evidence for missing secrets, mismatched text/count/state, missing or disabled controls, wrong foreground screen, unsupported commands, lost device/service connections and WebView access errors. Unknown errors remain unknown. Hints direct users to the captured hierarchy and MobileWright logs rather than removed panels. Traceback source lines are not treated as evidence that a command actually failed.

## Why it failed

After a failed run, Vortex reads the phone's own log for the time of that test and names a cause only when Android wrote one:

- **The app crashed** or **stopped responding**, with the error and the app's own code line when the phone logged them.
- **A permission popup was open**, **the home screen was open**, or another app was in front.

Script errors of a page inside the app (WebView) and crashes of a background part of the app are listed as evidence, not named as the cause. Whether they appear depends on the app and the phone. If the log or the phone's clock cannot be read within 8 seconds, the cause comes from the test error alone, as before. Reading the log changes nothing on the phone. It is not done for passed runs, simulated runs or benchmarks.

**Copy bug report**, under **Tests** after a run and in **Results**, copies the title, the steps up to the failure, expected and actual result, what the phone logged, the app version, phone model and error. The same text is saved in the report folder as `bug-report-1.txt`, one file per failed test. The phone's serial number is left out and secret values are masked, but read it before sending: an app's error text and the screenshot can show private data.

Tests saved from this version on keep a screenshot of the failing step, taken before the test closes the app. Save an older test again to get it.

A device lease blocks concurrent Vortex recording/replay. Preparation failure releases its lease without leaving a phantom active run. Cancellation stops owned runner work and releases the device. External programs are not stopped merely because they might compete.

Run journals record the process identity and recorder owner. On startup, journals whose recorder is still alive are left alone. Interrupted MobileWright processes are stopped only if PID, start time and command line still match. Reused PIDs are left running, and cleanup is reported. Foreign-engine journals are preserved without running their old cleanup logic.

Retries repeat the entire test, can repeat app changes, and require explicit repeat-safe confirmation. Failure evidence should be reviewed before enabling retries; retries do not repair an invalid locator.
