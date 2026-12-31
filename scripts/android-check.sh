#!/usr/bin/env bash
# Runs in GitHub Actions on a started emulator (.github/workflows/android.yml).
set -euo pipefail
mkdir -p "$VORTEX_EVIDENCE_DIR"
export VORTEX_ANDROID_SERIAL="$(adb get-serialno)"
A="adb -s $VORTEX_ANDROID_SERIAL"
trap '$A logcat -d -v threadtime > "$VORTEX_EVIDENCE_DIR/logcat.txt" 2>&1 || true' EXIT
$A shell input keyevent KEYCODE_WAKEUP
$A shell wm dismiss-keyguard
$A shell settings put secure show_ime_with_hard_keyboard 1
$A install -r "$RUNNER_TEMP/app.apk"
$A shell dumpsys window policy > "$VORTEX_EVIDENCE_DIR/policy.txt" || true
$A shell dumpsys package com.stockpilot.b2b > "$VORTEX_EVIDENCE_DIR/package.txt" || true
node node_modules/mobilecli/index.js devices || true
npm run test:android
