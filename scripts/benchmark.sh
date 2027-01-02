#!/usr/bin/env bash
# Runs in GitHub Actions on a started emulator (.github/workflows/benchmark.yml).
set -euo pipefail
mkdir -p "$RESULTS"
S="$(adb get-serialno)"
trap 'adb -s "$S" logcat -d -v threadtime -t 4000 > "$RESULTS/logcat.txt" 2>&1 || true' EXIT
adb -s "$S" shell input keyevent KEYCODE_WAKEUP
adb -s "$S" shell wm dismiss-keyguard
adb -s "$S" shell settings put secure show_ime_with_hard_keyboard 1
npm run bench:stockpilot -- --serial "$S" --clean "$APKS/clean.apk" --buggy "$APKS/buggy.apk" --results "$RESULTS"
