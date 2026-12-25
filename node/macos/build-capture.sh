#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
app=".macos-build/Glow Capture.app"
exe="$app/Contents/MacOS/glow-capture"
if [ -x "$exe" ] && [ "$exe" -nt macos/Capture.swift ] && [ "$exe" -nt macos/Encoder.swift ] &&
    cmp -s macos/Capture.plist "$app/Contents/Info.plist" &&
    codesign --verify --strict "$app"; then exit 0; fi
mkdir -p "$app/Contents/MacOS"
cp macos/Capture.plist "$app/Contents/Info.plist"
swiftc -parse-as-library -target arm64-apple-macos14.0 -module-cache-path .macos-build/cache macos/Capture.swift macos/Encoder.swift -o "$exe"
codesign --force --sign - "$app"
