# A Blender window as a Glow Screen on macOS

## Working prototype

[Run the macOS demo](../../node/macos/README.md) with `cd node && npm run screen`.
The [Screen IDL](../../firefly/screen.firefly) exposes GetInfo, Watch, Present,
Configure, Probe, ConnectInput and EndPresentation through the existing Glow browser link.
The shell discovers the resource and renders WebCodecs video or JPEG on a canvas.
On Blender 5.3.1 the browser selected the cube, rotated the viewport with
an Orbit drag and zoomed from 18.388 to 15.323. Blender reported the changes
and the browser displayed the updated image. Input uses Blender GUI event
simulation. [Network mode](../../node/macos/NETWORK.md) supports pinned
browsers and direct Glow peers over TLS. Generic Cocoa input remains open.

## Video profile contract

The existing Screen IDL carries both profiles. GetInfo reports the preferred
profile and maximum frame rate. A provider offering `glow.avc.annexb.v1`
also accepts `glow.jpeg.v1` for fallback. Each Firefly frame carries a
complete access unit split into ordered chunks of at most 56,000 bytes.
Frame numbers start at 1. Timestamps are monotonic microseconds relative
to the presentation, sampled at the provider after encoding.

AVC uses H.264 Main level 3.1 (`avc1.4d001f`), four-byte Annex B start
codes, inline SPS and PPS before IDRs, no frame reordering and a maximum
keyframe interval of 30 frames. The largest inter-frame mode targets 5 Mbps. Every new
presentation forces an IDR. The host serializes native picture requests
and waits for Firefly writes before requesting another picture. This lets
the helper skip superseded raw captures without losing encoded dependencies.
The browser closes each decoded VideoFrame after drawing.

## Adaptive presentation and timing

GetInfo advertises the preferred profile's modes. Present establishes the
maximum requested frame rate. Configure accepts a session UUID, exact
advertised width and independent-frame flag. It returns the effective mode,
including the frame rate cap. JPEG requires independent frames. Only the
authenticated session owner may configure or probe an active presentation.
Each chunk carries the mode used for that picture. An in-flight picture can
finish at the previous size after Configure returns. AVC transitions begin
with a new IDR. The logical workspace and input revision remain unchanged.
Both ends need the updated Screen schema.

Auto selects the smallest mode covering the canvas in device pixels, up to
the source size. Once per second it checks RPC RTT, estimated delay and
decoder time. Two pressured samples lower the ceiling by one step. Five
healthy samples allow a one-step increase. Low fps alone never implies
congestion. A decoder averaging over 90 ms for two samples triggers AVC
independent frames for the remainder of the session, even with a manual
resolution. This allows flushing WebCodecs after each frame and can consume
more bandwidth. A bitrate of zero means no advertised target.

Probe returns microseconds on the same presentation clock as VideoChunk.
The browser estimates clock offset from the midpoint of the lowest RTT
among the last ten probes. Each interval reports drawn fps, payload Mbps,
latest RTT, average native scaling/encoding time and average time from
assembled picture to canvas draw. Estimated p95 adds native encode duration
to the clock-aligned delay from provider timestamp to draw. It excludes
input dispatch, application rendering, capture wait, native socket transfer
and physical display scanout. Asymmetric transport can bias this estimate.

## Keyboard and navigation

ScreenInfo advertises keyboard and pointer capabilities separately. The
Blender demo enables both with the same exclusive ConnectInput lease and
disables both in view-only mode. InputEvent adds KeyChange at tag 5.
Each transition carries a physical KeyboardEvent.code, a down flag and
a string that is empty except for printable ASCII on key presses. The
provider validates transitions and maps allowed codes to Blender event
names. Modifier state travels with each simulated native event. The last
normalized pointer position determines which editor receives a shortcut.

The canvas handles keyboard events only while focused and controlling.
Mouse moves can coalesce between transitions. Key changes, buttons, wheel
and focus changes share one sequence and geometry revision. On blur, input
cancellation, timeout or disconnect the provider releases the held mouse
button before releasing keys in reverse press order. Pan and Zoom synthesize
Shift or Control around a middle drag. View buttons send numpad or Home
events over the same stream. See the [control guide](../../node/macos/README.md#navigation-and-keyboard).

## Original design study

Feasibility study for [GPE-002](../../specs/GPE-002-distributed-screens.md).
Use a native adapter in the logged-in Mac user's GUI session. Glow owns
the Screen reference and presentation sessions. Blender owns the scene,
rendering and window. The adapter can serve other Cocoa apps if they
accept process-targeted pointer events.

```text
Mac                                                          browser
Blender window → ScreenCaptureKit → encoder → Node → Firefly → canvas
Blender process ← event_simulate ← Unix socket ← Node ← Firefly ← pointer
```

## Evidence and limits

- Checked macOS 26.5.2 arm64, Blender 5.3.1, Swift 5.10 and SDK 14.4.
  A Node child process ran the installed Blender executable with --help.
  A compile-only Swift check passed for window filtering, SCStream,
  capture and posting preflights, middle drag and postToPid.
- Run `node docs/screen/probe.mjs` from the repository root. The
  [experimental IDL](probe.firefly) compiles. Two in-memory Glow nodes
  exercise nested Reader transfer from Present and Writer transfer from
  ConnectInput, with simultaneous synthetic traffic. A 56,000-byte payload
  encodes as 56,031 bytes. The probe supplies the module and registry
  directly and bypasses network admission. It implements only those two calls.
- The original probe used synthetic frames. The live results above supersede it.

## Launch and lifetime

Launch from a local, explicitly enabled action in Node. Use a configured
binary and fixed arguments. Do not accept executable paths, shell commands,
Python, or document paths from the viewer. For an isolated smoke test use
[child_process.spawn](https://nodejs.org/api/child_process.html) with the
[Blender CLI](https://docs.blender.org/manual/en/3.0/advanced/command_line/arguments.html).

```js
import {spawn} from 'node:child_process'
const child = spawn('/Applications/Blender.app/Contents/MacOS/Blender', [
    '--factory-startup', '--disable-autoexec',
    '--window-geometry', '100', '100', '1280', '800'
], {shell:false, stdio:['ignore','inherit','inherit']})
```

Handle error, spawn, exit and a readiness deadline. On spawn send the
PID over inherited private pipes to a signed Swift helper. Bind to the
running instance, verify the expected bundle ID and match SCWindow by PID
and window ID. Require local selection if ambiguous. Exclude splash windows,
menus and secondary windows. Publish only after a complete frame, consistent
with [legacy readiness](../../specs/GPE-013.1-application-startup-and-runtime-context.md).
A new window incarnation gets a fresh Screen. Remove it on window loss or
process exit. EndPresentation and viewer disconnect leave Blender running.

[server.js](../../node/src/server.js) currently restores other resource types
as journals. Explicitly retire stale Screen entries before restoration and
before accepting peers. Sessions and input leases are ephemeral. Never resume
control from a persisted PID or silently switch targets.

## Capture and output

1. Use [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos)
   and a [single-window filter](https://developer.apple.com/documentation/screencapturekit/sccontentfilter)
   with desktopIndependentWindow. Require [screen recording consent](https://support.apple.com/guide/mac-help/control-access-to-screen-and-system-audio-recording-mchld6aa7d23/mac).
   Disable shadows, audio and cursor. Track actual frame content rectangle,
   pixel scale and window position. Never substitute display capture.
2. Start with independent JPEG frames at up to 1280×800 and 15 fps, sRGB,
   preserving aspect ratio. Use ImageIO and draw decoded ImageBitmaps to a
   canvas. Retain the latest complete frame for idle windows and new viewers.
   Use bounded length-prefixed binary IPC. When congested, replace the pending
   raw frame and finish the in-flight frame. Never block the capture callback.
3. Negotiate a profile such as glow.jpeg.v1 and fps before streaming. Use
   monotonic microseconds from session start. Split into chunks up to 56,000
   payload bytes. Bound a frame to 1 MiB and 19 chunks. Check count, order,
   frame number, dimensions, timestamp and revision before display. Permit one
   assembling frame per viewer. A geometry change pauses input, ends the old
   presentation and requires a new Present with fresh geometry in this subset.
   Watch sends an initial snapshot and subsequent updates, then EOF on closure.
4. [Glow](../../node/src/core.js) limits remote items to 60,000 bytes.
   [Firefly](../../firefly/src/streams/endpoint.js) sends one credit per next().
   At 30 ms RTT, a four-chunk frame takes roughly 120 ms of credit cycles
   in steady state, about 8 fps before additional costs. This is an estimate.
   Measure before adding a bounded credit window. Account for the 120-second
   stream idle timeout with explicit renewal or reattachment.
5. For interactive 3D, test [VideoToolbox](https://developer.apple.com/documentation/videotoolbox/vtcompressionsession)
   H.264 with real-time encoding and no frame reordering. Negotiate support
   with [WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/VideoDecoder/isConfigSupported_static).
   Define AVC configuration, timestamps and keyframe boundaries. Send codec
   configuration and an IDR on attach or recovery. Drop before encoding or
   resume from an IDR. Never drop arbitrary compressed deltas.

## Pointer path and safety

Use a dedicated shell view. The generic explorer does not handle nested
endpoint results. ConnectInput returns a Writer so the current caller API
can send reliable ordered events without exposing its stream session.
This is a proposed binding for the draft, which passes a stream argument.
The initial study excluded Configure, keyboard, clipboard, audio and multi-window composition. Use authenticated WSS and explicitly pinned clients. The current
plain loopback demo and first-client enrollment are insufficient for Screen.

- Separate launch, discovery, Screen.View, Screen.Interact and end-session
  checks. Bind a random session to principal, live link and window. Require
  explicit local control approval, an indicator and a local revoke action.
  Keep a single exclusive input lease with a short renewal deadline. Bound
  events and queues. A helper watchdog releases held buttons on IPC loss.
- Browser pointer coordinates are CSS pixels. Subtract the rendered content
  origin, divide by the displayed content dimensions and reject letterbox
  hits. Use normalized top-left coordinates in [0,1). Map them through the
  actual captured content rectangle into Quartz global screen points. Avoid
  multiplying by devicePixelRatio. Test Retina scaling, title bar offsets,
  negative display origins and moved windows. Reject stale revisions,
  nonfinite coordinates and invalid button sequences. Cancel an active drag
  on out-of-bounds loss. Release buttons even when the last position is stale.
- Use pointer capture, suppress the canvas context menu, preserve down/up
  order, and coalesce only adjacent moves before numbering events. Send
  middle down, otherMouseDragged with center button, then middle up for orbit.
  Test wheel zoom separately. On blur, pointercancel, lost capture, lease
  expiry, window change or disconnect, clear held state at the provider.
- Check [posting access](https://developer.apple.com/documentation/coregraphics/cgpreflightposteventaccess%28%29)
  separately. Use [CGEvent.postToPid](https://developer.apple.com/documentation/coregraphics/cgevent/posttopid%28_%3A%29)
  only for the launched instance. PID targeting does not select a window.
  Require the correct frontmost window, reject ambiguous dialogs and revoke
  on focus loss. Never fall back to global input. Keep the helper view-only
  if posting is unavailable. Use a second device for this test so the browser
  does not take host focus. This shares the Mac GUI session.
- [Blender's Cocoa backend](https://github.com/blender/blender/blob/main/intern/ghost/intern/GHOST_SystemCocoa.mm)
  consults live cursor position during some grabbed operations. Test with
  the physical cursor parked elsewhere. A successful click is insufficient.
  If dragging fails, evaluate a dedicated GUI session or Blender-specific
  adapter. The installed build has Window.event_simulate under
  --enable-event-simulate. A disposable background call crashed in that
  function. [Upstream event handling](https://github.com/blender/blender/blob/main/source/blender/windowmanager/intern/wm_event_system.cc)
  skips ordinary GHOST events in simulation mode. Avoid enabling that mode
  on a user's working session.

## First decision test

Before building a video pipeline, use a throwaway visible Blender window
and locally approved input. Verify selection, orbit, release and wheel zoom
with the real cursor elsewhere. Then verify that another app receives no
events after focus changes. If this passes, add read-only JPEG presentation,
then connect the lease-controlled pointer path. Test unplugging the viewer
mid-drag, resizing during input, reconnecting to a static scene and denying
a second controller. Measure frame size, queue depth, CPU/GPU usage and
median and p95 input-to-visible-change latency on loopback and LAN.

## Native experiment update

The [local pointer probe](../../node/macos/README.md) implements the launch,
inspection and fixed gesture path described above. Inspection on Blender
5.3.1 matched the 1,100 × 700 window to a 2,200 × 1,400 workspace at 2×.
With Accessibility granted, Quartz delivered two accurately placed moves
when the window ID was specified. The native test did not select, orbit or
zoom. In two separate visible Blender GUI sessions, Node-driven
`Window.event_simulate` selected the cube, orbited 34.4° and reduced view
distance to 83.3%. The repeat run also verified release with 0° of drift.
Use the Blender-specific input driver for a dedicated remote instance.
Normal local input is unavailable in this mode. Generic legacy app input
remains open. Neither experiment captures pixels or connects a browser.
