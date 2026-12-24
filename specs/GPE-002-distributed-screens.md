# GPE-002: Distributed Screens

- Project: Glow
- Status: Draft
- Category: Resource Interface Extension
- Date: 2026-12-18
- Dependency: GPE-001 — Firefly Typed Streams

## 1. Abstract

This proposal defines `Screen`, an independently addressable Glow resource representing a graphical interface. A screen produces graphical output and may consume user input through Firefly typed streams. Applications, screen providers, compositors and input sources may execute on different nodes. Remote graphical interaction requires no new transport primitive beyond Firefly RPC and streams.

## 2. Terminology and scope

A **screen** is a logical graphical interface, not necessarily a physical monitor. It may represent an application window, desktop, virtual display or offscreen renderer. A **provider** implements the screen resource; a **compositor** presents one or more screens; a **presentation session** binds a viewer and optionally an authorized input source to a screen. A process may expose multiple screens, and a screen may be backed by an external application or device.

The keywords MUST, SHALL, SHOULD and MAY express normative requirements. All IDL examples are illustrative pending final Firefly IDL syntax.

## 3. Resource model

A Screen SHALL use the normal Glow resource identity, addressing, discovery and lifecycle mechanisms. Screen identity SHALL be independent of any individual presentation or stream. Address ownership, packet provider and lifecycle dependency remain distinct. Creation or destruction of a presentation session SHALL NOT require a registry mutation. A viewer disconnect SHALL NOT by itself terminate the application or destroy its screen. Explicit lifecycle dependencies and application policy MAY do so.

```text
resource Screen {
    GetInfo() -> ScreenInfo
    Present(options: PresentationOptions) -> Presentation
    ConnectInput(session: SessionId, events: Stream[UIEvent])
    Watch() -> Stream[ScreenEvent]
    Configure(config: ScreenConfig) -> ScreenInfo
    EndPresentation(session: SessionId)
}
```

Configure is privileged and may be unsupported. EndPresentation is idempotent and terminates only the specified session. Application termination is a separate resource operation.

## 4. Presentation negotiation

A provider SHALL advertise supported representations and relevant capabilities. An initial interoperable profile SHOULD support encoded video. Additional profiles MAY carry pixel regions, drawing commands, scene updates or text updates. Representation choice, codec, dimensions, frame rate, color characteristics and delivery contract are negotiated before delivery. Unsupported mandatory constraints SHALL be rejected, not silently weakened.

```text
struct Presentation {
    session: SessionId
    geometry: ScreenGeometry
    output: ScreenOutput
}
variant ScreenOutput {
    Video(Stream[VideoFrame])
    Pixels(Stream[PixelRegion])
    Commands(Stream[DrawCommand])
    Scene(Stream[SceneUpdate])
    Text(Stream[TextUpdate])
}
```

Each representation has its own typed stream and profile specification. Optional audio MAY be negotiated as an independent typed stream; synchronized media SHALL share an explicitly defined timebase. For encoded video, codec initialization, timestamps, keyframe recovery and discontinuity handling SHALL be defined by the video profile. A newly attached viewer SHALL be able to obtain a decodable starting point. Screen geometry and codec changes SHALL be signaled before dependent output is interpreted.

## 5. Input model

Input SHALL be scoped to a presentation session and authorized independently of viewing. The provider SHALL validate events, coordinate ranges, supported devices and session state. The initial interoperable input profile SHOULD include pointer, keyboard, text input and focus events.

```text
struct UIEvent {
    sequence: u64
    geometry_revision: u64
    event: InputEvent
}
variant InputEvent {
    PointerMove { x: f32, y: f32 }
    PointerButton { x: f32, y: f32, button: MouseButton, pressed: bool }
    Scroll { dx: f32, dy: f32 }
    Key { code: KeyCode, pressed: bool, modifiers: KeyModifiers }
    TextInput { text: String }
    Focus { focused: bool }
    Touch { points: List[TouchPoint] }
}
```

Coordinates are relative to the negotiated screen geometry, not the physical client display. The geometry revision identifies the coordinate space in effect. Stale geometry events SHALL be rejected or explicitly transformed according to the profile. Physical key events and committed text are distinct; keyboard layout, IME composition, touch identity and precise coordinate conventions require profile definitions.

## 6. Delivery and flow control

GPE-001 defines stream semantics. The initial input profile SHALL use a reliable ordered stream. Pointer movement MAY be coalesced before enqueueing, provided that causal ordering with button, key and touch transitions is preserved. Button and key transitions SHALL NOT be silently dropped. Optional low-latency input profiles MAY separate coalescible motion from reliable transitions, but SHALL define cross-stream ordering or include sufficient state in transitions.

Video MAY use reliable ordered delivery initially; latency-sensitive profiles SHOULD support bounded queues, deadlines and loss-aware recovery. Arbitrary removal of encoded delta frames is insufficient: the media profile must account for codec dependencies. Output fan-out SHALL isolate subscriber buffering and flow control; a slow viewer SHALL NOT cause unbounded buffering or stall unrelated viewers.

## 7. Geometry and screen events

ScreenInfo SHOULD describe title, geometry, supported representations, input capabilities and configuration capabilities. ScreenGeometry includes logical dimensions, pixel dimensions, scale and a monotonically increasing geometry revision within the screen incarnation. ScreenEvent SHOULD expose geometry changes, metadata changes, focus changes, availability and closure. A watch subscription SHALL provide a coherent initial snapshot or revision boundary, so clients can reconcile changes without a race. Configuration requests SHALL return effective geometry and distinguish a shared screen resize from presentation-local scaling. Clients SHALL NOT assume they can resize a shared application merely by resizing a local window.

## 8. Sessions and input arbitration

Multiple independent read-only presentations MAY coexist. The recommended initial interactive policy is a single exclusive input lease per screen; explicit shared input policies MAY be implemented later. Focus and input leases are provider-authoritative and revocable. Session IDs alone do not confer permission. When an input stream disconnects, a lease expires or focus is revoked, the provider SHALL release held keys/buttons, cancel active touches and clear other transient input state. Reattachment requires authorization and a fresh input state. Session termination SHALL close associated streams and release resources without implicitly closing the screen.

## 9. Compositor responsibilities

A compositor is a Glow client that discovers or receives screen references, negotiates presentations, decodes output, places screens in a local workspace, maps coordinates, manages local focus and forwards authorized input. The compositor MAY combine screens from multiple nodes and MAY itself expose its composed output as a Screen. It SHOULD avoid unnecessary re-encoding where direct presentation is possible. Application execution and window presentation are independent. Local layout, decorations and scaling are compositor policy; application-level layout remains provider policy. Clipboard, drag-and-drop, accessibility and file transfer are separate optional capabilities, not implicit screen permissions.

```text
Application A (node A) -- Stream[VideoFrame] --+
Application B (node B) -- Stream[VideoFrame] --+--> Compositor (node C)
Application C (node D) -- Stream[VideoFrame] --+
                         <-- Stream[UIEvent] -- focused screen
```

A browser compositor MAY use libp2p, WebCodecs and browser input APIs. Native providers MAY bridge existing window systems or use offscreen rendering. No particular platform or toolkit is required.

## 10. Security

Providers SHALL authenticate peers and authorize discovery where required, viewing, input, configuration and session control independently. Capabilities SHALL be scoped to screen, role and session as appropriate; revocation SHALL terminate corresponding access. Screen traffic SHALL use authenticated confidential transport. Providers SHALL bound sessions, rates, frame sizes, decoded dimensions and queued input, and SHALL reject malformed data. Capture and injection into existing applications SHALL respect platform permissions and user consent requirements. Clipboard, microphone, camera and file access require separate authorization. Screen recording and forwarding are distinct capabilities where enforceable; a viewer receiving pixels cannot be technically prevented from copying them solely by protocol policy.

## 11. Reference applications

A browser-based desktop can present an IDE running on one node and a GPU application running on another. An application can continue executing when its viewer disconnects. A read-only viewer or recorder can subscribe independently of an interactive client. A compositor may expose its own output as a screen, enabling nested desktops. Existing GUI applications can be integrated using capture and input adapters, subject to operating-system restrictions. Native applications may later expose richer drawing or scene representations without changing the core abstraction.

## 12. Implementation roadmap

1. Define Screen resource and initial video/input profiles, session lifecycle and authorization. Depend on GPE-001 reliable ordered streams.
2. Implement a native or offscreen screen provider and a single-screen browser viewer. Test geometry changes, input mapping, key release on disconnect, reconnect and bounded queues.
3. Implement a multi-screen compositor, independent viewers, exclusive input leases and screen discovery.
4. Add latency-sensitive video delivery, adaptive quality, audio and alternative graphical representations. Measure input-to-photon latency, bandwidth, recovery and resource consumption under loss.

This proposal does not expand the existing Glow Phase 1 registry and connectivity scope.

## 13. Open decisions

- Exact Firefly IDL syntax, representation profile types and negotiation encoding.
- Mandatory codec and browser interoperability baseline; timestamp and synchronization conventions.
- Coordinate units, geometry transitions, keyboard/IME and touch semantics.
- Input lease acquisition, revocation and shared-input arbitration APIs.
- Provider-specific capture and injection mechanisms.
- Clipboard, accessibility, drag-and-drop and audio extensions.
- Damage tracking, alternative rendering profiles and compositor recursion limits.

## 14. Proposed resolution

Adopt Screen as the canonical addressable graphical-interface resource in Glow. Screens produce typed output streams and optionally consume typed input streams. Compositors present screens independently of application execution. Screen sessions are ephemeral, authorization-scoped and transport-independent. The initial profile uses encoded video and reliable ordered input; other representations and delivery modes are subsequent profiles. The proposal number, interface signatures and recommended exclusive input policy remain draft decisions pending review.
