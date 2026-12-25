# Blender pointer experiment

This is a local experiment for [GPE-002](../../specs/GPE-002-distributed-screens.md).
It uses an Apple Silicon Mac, Swift command line tools, Node.js 24 and the
standard Blender installation in /Applications. Tested with Blender 5.3.1.
It does not run a network listener or record the screen.

## Results on Blender 5.3.1

| Delivery path | What Blender reported |
| --- | --- |
| Quartz to PID | No selection, rotation or zoom |
| Quartz to PID with explicit window fields | Two moves within two pixels of the target. No button or wheel events in the trace and no viewport change |
| Blender GUI event simulation | Two successful runs. Cube selected, 34.4° orbit, zoom distance ratio 0.8333. A move after release produced 0° additional orbit in the second run |

The native delivery limitation is specific to the tested configuration.
The modal trace observes only events that reach it. Blender's orbit operator
can consume drag events first, so viewport changes determine success.

## Reproduce the successful experiment

From the repository root on this Mac with Node.js 24 and Blender installed:

```sh
cd node
npm run blender -- --simulate
```

This command uses a disposable **GUI** instance with
`--enable-event-simulate`. Ordinary native input is disabled in this
instance. Do not use this flag for a working session or combine it with
`--background`. A separate earlier background probe crashed Blender.
The Node launcher sends one fixed gesture over a private temporary directory.
A Blender main-thread timer consumes one event at a time through
`Window.event_simulate` and acknowledges by removing the request.
The test moves back to the cube after releasing the middle button and
checks that the orbit has stopped. No macOS Accessibility grant or helper
build is needed for this path. This file handshake is a test fixture.
For interactive use, replace it with a bounded local channel and consume
ordered pointer events on the Blender main thread.

## Native inspection

From the repository root, build once and check access.

```sh
cd node
npm run blender:build
npm run blender -- --check
npm run blender -- --inspect
```

The build runs Swift checks for Retina conversion with a negative display
origin, boundary rejection, gesture ordering and button release on simulated
focus loss. Inspection starts a temporary factory scene. Keep Blender in
front, with one window entirely on a single display. If macOS leaves the
terminal in front, switch to Blender as soon as its window opens.
Inspection validates the target and planned gesture without sending events.
The launcher closes its own Blender process on completion. Do not open
documents or work in this temporary instance.

## Live Quartz run

Only proceed on a machine where you intend to allow synthetic input.
Event posting requires macOS Accessibility permission. In System Settings →
Privacy & Security → Accessibility, use + and Command-Shift-G to select
the absolute path printed by `pwd` in the node directory followed by
`/.macos-build/Glow Mouse.app`. Node uses LaunchServices to open this
ad hoc signed app separately. Check access again after adding it. Rebuilding the helper may invalidate permission. Revoke the grant
after testing. Screen Recording is unnecessary.

```sh
npm run blender -- --check
npm run blender -- --live
```

Park the physical cursor away from the test window. Leave the mouse and
keyboard alone during the test. The launcher refuses to start the live
experiment when the posting preflight fails. The Swift helper posts
a fixed sequence to the child Blender PID only. It clicks the projected
cube center, drags the middle button, releases it, returns to the cube
and scrolls. A change of foreground application or window bounds aborts
the sequence. Cleanup attempts a final button-up on the original process
if a button is held. There is no global input fallback.

The common Python telemetry script disables continuous cursor wrapping for this
experiment, deselects the cube and reports the projected coordinates,
selection, view quaternion and distance using Blender's main-loop timer.
Only the separate simulate.py driver uses Blender event simulation. The test requires selection, more than one
degree of orbit and more than a one-percent change in zoom. A posting
count by itself proves none of these. This checks one bounded gesture. Continuous cursor grabs, background operation and modal
dialogs remain untested.

Node checks that Blender's telemetry matches the launched PID. Swift
checks the target's parent PID, exact startup arguments including the
bundled scene script, bundle ID and executable, and requires exactly one
visible normal-layer window. The disposable scene uses a unique temporary
directory for configuration, telemetry and Blender quit recovery.
