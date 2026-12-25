#!/bin/sh
set -eu
app=".macos-build/Glow Mouse.app"
exe="$app/Contents/MacOS/glow-mouse"
# Reuse an unchanged app so a routine build preserves its Accessibility grant.
if [ -x "$exe" ] && [ "$exe" -nt macos/Mouse.swift ] &&
    cmp -s macos/Info.plist "$app/Contents/Info.plist" &&
    cmp -s macos/scene.py "$app/Contents/Resources/scene.py" &&
    codesign --verify --strict "$app"; then
    "$exe" --test
    exit 0
fi
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp macos/Info.plist "$app/Contents/Info.plist"
cp macos/scene.py "$app/Contents/Resources/"
swiftc -target arm64-apple-macos14.0 -module-cache-path .macos-build/cache macos/Mouse.swift -o "$exe"
codesign --force --sign - "$app"
"$exe" --test
