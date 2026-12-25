# Blender Screen on macOS

This is an experiment for [GPE-002](../../specs/GPE-002-distributed-screens.md).
It uses an Apple Silicon Mac, Swift command line tools, Node.js 24 and the
standard Blender installation in /Applications. Tested with Blender 5.3.1.
Use macOS 14 or newer in a logged-in desktop session.

For access from a second computer or other Glow nodes, follow the [network setup](NETWORK.md).

## Run the local browser demo

From the repository root, run

```sh
cd node
npm ci
npm run screen
```

The first run builds `.macos-build/Glow Capture.app`. In System Settings →
Privacy & Security → Screen & System Audio Recording, enable **Glow Capture**
and rerun the command if necessary. The helper is locally signed. After a
rebuild macOS may require removing and re-adding the app. No Accessibility
permission is needed for this demo.

Open the full private link printed by Node in one browser tab on this Mac.
Keep the link private. It contains a per-run credential and pins the host
identity. The host listens on loopback over HTTP and WebSocket, enrolls
the first authenticated browser identity and uses an in-memory registry.
Do not forward the port. The disposable Blender process runs as your user
and can access local files.

1. Wait for the Blender image and choose **Take control**.
2. Click the gray cube to select it. Middle-drag to orbit, or enable
   **Orbit** and left-drag. Scroll over the viewport to zoom.
3. **End session** releases control and stops this presentation.
   Press Ctrl+C in the terminal to stop capture and discard the scene.

Use `npm run screen -- --view-only` to disable input at the provider.
Both modes launch a fresh GUI with event simulation enabled, which disables
ordinary local input in that Blender window. Leave its size and 3D workspace
unchanged. Opening additional windows or changing the workspace can end
the demo. Audio and clipboard sharing are unsupported.

## Navigation and keyboard

Choose **Take control** and keep the pointer over the Blender editor you
want to operate. The green outline shows keyboard focus. Click the canvas
to restore it. **Shift + Tab** moves focus back to the browser toolbar.
Use **End session** to release control completely.

| Action | Mouse or shortcut | Without a middle button or numpad |
| --- | --- | --- |
| Select | Left click | Turn off the active drag tool and click |
| Orbit | Middle drag | Orbit + left drag |
| Pan | Shift + middle drag | Pan + left drag |
| Zoom | Wheel or Ctrl + middle drag | Zoom + left drag |
| Front, right, top | Numpad 1, 3, 7 | Front, Right, Top |
| Toggle projection | Numpad 5 | Perspective / Ortho |
| Frame selection or scene | Numpad period or Home | Frame selected or Frame all |

Click an active drag tool again to return to selection. View shortcuts are
below the canvas. Try **Tab** for Edit Mode, **Shift + A** for the Add menu,
**G**, **R** or **S** for transforms, and **Esc** to cancel. Shortcut
behavior depends on Blender's active editor and mode.

Shift, Control, Option and Command are forwarded when the browser delivers
them. macOS and the browser can intercept shortcuts. Shift + Tab is reserved
for keyboard navigation. Text input supports printable ASCII without IME,
paste or key repeat. Avoid entering sensitive text into the remote window.

## Adaptive streaming

Leave **Quality** on **Auto** to adapt to the viewport and sustained
latency, or choose a resolution during playback. Changes affect only
the video stream. The Blender workspace and mouse coordinates stay fixed.

| Video size | H.264 maximum fps | Inter-frame target |
| --- | ---: | ---: |
| 660 × 420 | 15 | 1.2 Mbps |
| 880 × 560 | 24 | 2.8 Mbps |
| 1100 × 700 | 30 | 5 Mbps |

The line above the image shows actual resolution, drawn fps / cap, payload
bitrate, RPC round trip, encoding and decoding time, and estimated p95 delay
from encoding to canvas drawing. See the [timing definitions](../../docs/screen/README.md#adaptive-presentation-and-timing).
**Intra** means the viewer detected sustained decoder buffering and switched
to independent H.264 pictures at up to 15 fps. This trades bandwidth for
lower delay. Reconnect to retry inter-frame delivery.

## Video profiles

ScreenCaptureKit captures only the launched window. The default profile
uses VideoToolbox hardware H.264 at 1100 × 700, up to 30 fps. The terminal
reports hardware encoder availability. The browser displays **H.264 /
WebCodecs** after the first decoded picture. WebCodecs requests low latency
and prefers hardware decoding. The browser decides how to decode.

If the encoder cannot initialize, the browser lacks AVC support, or the
decoder fails to start, the viewer can use **JPEG** at up to 15 fps.
Run `npm run screen -- --jpeg` to force this profile for comparison.
A decoder failure after playback starts ends the session. Use **Reconnect**
to request a fresh keyframe.

Only one AVC presentation can own the encoder's reference chain at a time.
The native helper retains the latest capture and encodes on demand over a
private Unix socket. The viewer pauses reads under decoder pressure.
Idle capture can refresh once a second in inter-frame mode. New capture data wakes the
encoder immediately when a request is waiting.

The [Screen provider](../src/screen.js) streams chunks over Firefly.
Blender's [timer](screen.py) translates normalized browser positions into
bottom-left workspace pixels and posts events inside Blender. A single
controller holds the input stream. Loss of focus releases held buttons and keys,
and five seconds without input or heartbeat revokes control.

## Standalone pointer experiments

The following earlier probes run without a network listener or capture.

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
