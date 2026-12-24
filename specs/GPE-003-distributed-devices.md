# GPE-003: Distributed Devices

| Attribute | Value |
|---|---|
| Project | Glow |
| Proposal | GPE-003 |
| Status | Draft |
| Category | Resource Interface Extension |
| Date | 2026-12-18 |
| Dependencies | Glow Architecture Specification, GPE-001 (Firefly Typed Streams) |
| Related | GPE-002 (Distributed Screens), GPE-002.1 (DOM Screen Profile) |

## 1. Abstract

Glow enables applications to use and provide capabilities throughout a trusted network independently of the physical machine on which they execute. This proposal establishes a common model for exposing physical devices, virtual devices and composite capabilities as ordinary Glow resources.

An application selects suitable resources by interface, capabilities, authorization and operational constraints rather than by host operating system, hardware bus or device category. Device I/O uses Firefly RPC and typed streams. Providers retain authority over implementation, physical access, configuration, arbitration and lifecycle.

This proposal defines common behavior and the structure of future device profiles. It does not introduce a mandatory Device primitive, prescribe a driver architecture or require replacement of existing operating systems.

MUST, SHOULD and MAY express normative requirements of this draft. Example interfaces, names and identifiers are illustrative until the Firefly IDL is finalized.

## 2. Motivation

The physical attachment of a peripheral is an unnecessary restriction on most applications. A television and a smartphone can both present video; a stereo attached to a desktop or a phone can both reproduce audio. A file on another trusted node can be consumed without copying its entire filesystem. A process on a home server can remain running while its user interacts through a mobile device.

Conventional systems address these cases with separate remote desktop, media casting, file sharing, device forwarding and remote execution protocols. Glow instead provides a common resource model: providers expose typed capabilities; consumers select and combine those capabilities.

The objective is a unified personal computing environment spanning heterogeneous devices, not a fully transparent hardware bus or a single distributed kernel.

## 3. Architectural principles

1. **Capability equivalence.** Compatible interfaces, versions and behavioral contracts determine substitutability, not device brands, host OS or implementation.
2. **Location transparency.** The application uses the same resource operations regardless of provider location. Reachability, latency, throughput and hardware constraints remain explicit.
3. **Provider diversity.** Physical, virtual, simulated, recorded and composite implementations are equally valid.
4. **Dynamic selection.** Applications and users can choose among compatible providers. Automatic selection and rebinding policies are a separate proposed extension.
5. **Incremental adoption.** Providers can wrap existing drivers, services and legacy protocols; native Firefly implementations are optional.
6. **Provider authority.** Providers arbitrate device access, enforce local permissions and maintain physical safety independently of replicated discovery state.
7. **Minimal core.** Device interfaces belong to the resource ecosystem rather than the Glow node protocol.
8. **Explicit failure.** Network and device failures must be observable; location transparency must not imply local-device timing, availability or atomicity.

## 4. Resource model

A device capability SHALL be exposed through an ordinary Glow resource with an IPv6 resource address, Firefly interface metadata, optional tags and lifecycle policy. A physical device MAY offer several distinct resources. A resource MAY aggregate capabilities from multiple devices, and a single provider MAY implement several resources.

A smartphone, for example, may provide Camera, AudioSource, AudioSink, Display and InputSource resources. An application requesting AudioSink need not know which other resources share the same phone.

The term device denotes a provider-backed capability in this proposal, not a required type hierarchy. There is no mandatory universal device RPC base class. Common descriptors, status and arbitration operations MAY be exposed through a standard companion control interface.

The architecture's distinction between resource address ownership, packet provider and lifecycle dependency is preserved. A provider restart, unplug or network disconnect is not by itself a resource deletion. The owning node alone mutates authoritative registry records using its existing monotonic revision sequence.

Device sessions, leases and streams are ephemeral operational objects, not registry resources by default.

## 5. Capability discovery

Applications discover resources through the existing registry and DNS tag mechanism. Tags are DNS hostnames under the cluster domain, not unique identifiers or type assertions. Multiple resources can share a tag. An application MUST validate the actual resource interface and negotiated capabilities.

Resource profiles define:

- Interface identity and compatible versions.
- Supported element types and I/O directions.
- Supported formats, modes and parameter ranges with units.
- Delivery contracts, timing requirements and buffering policies.
- Sharing and configuration rules.
- Optional functionality and operational limits.

Registry metadata SHOULD support coarse discovery. Detailed capabilities, status and available operating modes SHOULD be queried from the authoritative provider. A stale registry entry is not proof of device availability, and peer admission or discovery alone does not grant use.

Example selection:

1. Discover resources implementing AudioSink, optionally using a user-assigned tag such as stereo.home.example (illustrative cluster domain).
2. Query compatible codecs, sample rates, channels, latency and availability.
3. Check authorization and obtain required access.
4. Negotiate a supported effective configuration.
5. Attach the compatible typed stream directly or through an explicit adapter.

A resource providing an incompatible format is not interchangeable merely because it shares a tag. Conversion is a distinct capability and must be explicitly inserted or authorized.

## 6. Common interface patterns

Device data flows build on GPE-001. Source and sink are behavioral patterns, not necessarily IDL inheritance.

```text
resource StreamSource[T] {
    Subscribe() -> Stream[T]
}

resource StreamSink[T] {
    Consume(input: Stream[T])
}

resource Transform[T, U] {
    Apply(input: Stream[T]) -> Stream[U]
}
```

Profiles MAY specialize these patterns with configuration, lease or session parameters. For example:

```text
resource Camera {
    GetCapabilities() -> CameraCapabilities
    Capture(lease: LeaseId, options: CaptureOptions)
        -> CaptureSession
    Stop(session: SessionId)
}

struct CaptureSession {
    id: SessionId
    effective_config: CameraConfig
    frames: Stream[VideoFrame]
}

resource AudioSink {
    GetCapabilities() -> AudioCapabilities
    Play(lease: LeaseId, options: PlaybackOptions,
         input: Stream[AudioFrame]) -> PlaybackSession
    Stop(session: SessionId)
}
```

The example capture and playback operations negotiate or validate configuration before starting a session. A profile MUST define whether a method returns after attachment, acceptance or completion; the example returns after session acceptance, with later failures reported through stream termination or session status. Stop is idempotent and affects only the specified authorized session.

Providers MUST use the GPE-001 attachment, termination, authorization and bounded-buffering semantics. References cannot be assumed freely delegable until GPE-001 defines secure delegation. Direct data transfer is preferred where connectivity and permissions allow; an authorized relay or transform may be needed. Passing a resource or stream reference is not permission to use every operation of its provider.

Not all I/O is streaming. Random-access files, storage transactions, accelerator jobs and discrete actuator operations retain appropriate RPC semantics. Streams complement rather than replace them.

## 7. Configuration and sharing

A provider MUST advertise supported configurations, reject unsupported mandatory constraints and report the effective configuration. Accepted preferences MAY be adjusted within negotiated bounds.

Profiles MUST distinguish device-global configuration from per-session configuration. For example, a camera may support one physical capture mode but provide differently encoded subscriber streams. Opening a session MUST NOT silently alter another session's contract. A disruptive shared reconfiguration requires authorization and a profile-defined coordination policy.

Sharing is capability-specific:

| Capability | Example policy |
|---|---|
| Camera | Shared capture, coordinated device-global configuration |
| Microphone | Shared capture subject to consent |
| Audio sink | Mixer-managed concurrent playback or exclusive output |
| Display | Exclusive presentation or provider-managed composition |
| Keyboard | Focus-based routing; authorized observation only |
| Storage | File-level sharing or explicitly exclusive raw access |
| Compute | Scheduler-managed jobs, quotas or partitions |
| Actuator | Exclusive control with local safety policy |

An implementation need not support every sharing mode. The authoritative provider must decide conflicts for all resources sharing the same underlying physical constraint.

## 8. Access and leases

A lease is a bounded authorization to exercise a specified capability, subject to provider arbitration. A lease does not grant ownership of the physical device or unrestricted control over the node. Some non-contended operations may not require a separate explicit lease; they remain authorized.

Illustrative companion interface:

```text
resource DeviceControl {
    GetStatus() -> DeviceStatus
    Acquire(request: LeaseRequest) -> DeviceLease
    Renew(lease: LeaseId, duration: Duration) -> DeviceLease
    Release(lease: LeaseId)
    Watch(lease: LeaseId) -> Stream[LeaseEvent]
}

struct LeaseRequest {
    scope: CapabilityScope
    mode: AccessMode
    requested_duration: Duration
}

enum AccessMode { Shared, Exclusive }

struct DeviceLease {
    id: LeaseId
    provider_epoch: ProviderEpoch
    generation: u64
    granted_duration: Duration
    scope: CapabilityScope
    mode: AccessMode
}
```

- The provider MUST atomically arbitrate conflicting grants and bind each grant to an authenticated principal and authorized scope.
- Renewal and release MUST be authorized; a lease ID alone is not a bearer grant. Release is idempotent.
- Expiration is determined by the provider's monotonic clock. Granted duration is informational to the consumer, not a distributed guarantee of remaining validity.
- Leases MUST be revocable. Expiration, revocation or provider restart MUST invalidate affected access and close or detach dependent I/O sessions according to profile policy.
- Provider epochs MUST distinguish authority incarnations. Fencing generations or equivalent checks MUST prevent stale commands and queued operations from affecting a capability after an incompatible new grant.
- Exclusive access means the provider will not accept competing conflicting effects concurrently. It does not guarantee that a disconnected client immediately knows its lease has expired.
- The provider MUST stop, drain, cancel or otherwise isolate previously authorized outstanding work before activating an incompatible grant, according to the profile. Already completed effects cannot be undone by revocation.
- Separate active providers MUST NOT grant independent exclusive access to the same hardware unless they share an authoritative arbitration/fencing mechanism. Transparent provider failover is out of scope.
- Acquire retries require an idempotency contract to prevent accidental duplicate leases.

A presentation input lease defined in GPE-002 serves a similar purpose and SHOULD converge on compatible semantics without requiring its interface to change immediately.

## 9. Availability and hot-plugging

A provider SHOULD distinguish:

- resource existence (registry-visible identity);
- physical availability (attached, absent, disabled, permission denied);
- current operating state and contention;
- session and stream health;
- transport reachability from a particular consumer.

Provider status is authoritative but can become stale in transit. A status watch SHOULD supply an initial snapshot and a revision boundary so changes can be reconciled without races.

A provider MAY retain a logical resource while its hardware is temporarily absent and reuse that resource when the same capability is restored. It MUST NOT silently substitute a different physical device where identity, privacy or safety is material. If a resource is deleted, its allocated resource ID MUST NOT be reused. A replacement gets a new identity and may be discovered through the same tags or explicitly rebound.

This proposal does not add migration of a stable IPv6 resource address between owning nodes. A stereo moved from a desktop to a phone may be represented by a different resource; logical user bindings can identify the intended replacement. Tag equality alone does not establish identity.

On unplug, lost permission, provider failure or expired lease, affected sessions MUST terminate or explicitly enter a profile-defined suspended state. A reconnect MUST revalidate authority, availability and configuration. Stale input and commands MUST NOT be blindly replayed.

## 10. Standard capability profiles

The following profile families are proposed. Their identifiers, exact interface shapes and schemas remain draft decisions.

| Candidate proposal | Capability family | Examples |
|---|---|---|
| GPE-003.1 | Human input | Keyboard, pointer, touch, game controller |
| GPE-003.2 | Audio I/O | AudioSource, AudioSink, mixer |
| GPE-003.3 | Video capture and processing | Camera, VideoSource, VideoDecoder, encoder |
| GPE-003.4 | Display and presentation | Display, VideoSink, compositor adapters |
| GPE-003.5 | Sensors and actuators | Sensor[T], Actuator[T], measurement and command contracts |
| GPE-003.6 | Storage | Adapters for existing File, Directory and Log resources; optional BlockDevice |
| GPE-003.7 | Compute and acceleration | Job execution, compute devices, accelerator services |

Each profile MUST define data schemas and units, version negotiation, permissions, session lifecycle, sharing, configuration, delivery policy, failure behavior and relevant timing constraints. It SHOULD include conformance tests for at least two equivalent implementations when practical.

### Screen versus Display

GPE-002 Screen is a logical producer of an interactive presentation and optional input consumer. A Display presents content to a physical or virtual viewing surface. A compositor is a consumer of Screens and may itself provide a Screen. It can select a Display or provide a local browser-based presentation.

A television could expose VideoSink, Display and decoder capabilities through a composite provider. A smartphone can expose the same capabilities subject to platform permissions. The DOM profile can render structured UI locally without requiring a video decoder. Screen and Display are complementary; neither should be overloaded to mean the other.

### Storage and compute

Existing file semantics remain random-access with explicit offsets. File and Directory access must preserve permissions and consistency contracts; uniform access does not imply a globally merged filesystem, automatic replication or offline coherence. Log[T] remains persistent indexed storage rather than an ephemeral stream.

Compute resources are not assumed to be interchangeable processors at the instruction level. Applications select compatible execution environments or job interfaces, subject to supported packages, scheduling, accelerator support, quotas and authorization. Existing process supervision and durable desired-state rules remain in force.

## 11. Timing and transport

Delivery is negotiated according to GPE-001. The initial interoperable implementation uses reliable ordered streams. Latency-sensitive profiles MAY later support deadline-aware or lossy delivery, with explicit recovery and no silent downgrade.

Media profiles MUST define timestamp units, clock domains, discontinuity handling and buffering. A source may use a hardware clock; an output may use another. Cross-provider audio/video synchronization requires clock mapping and uncertainty estimation, and may require buffering or drift compensation. A shared network does not imply a shared clock.

A common clock service is a candidate independent extension. No universal time precision or deterministic control deadline is assumed.

Input profiles MUST preserve meaningful ordering and transitions, release held controls after disconnect and define local routing/focus. Physical control profiles MUST enforce local constraints, interlocks and safe behavior when commands expire or connectivity fails. General network transport MUST NOT be treated as a hard-real-time safety mechanism.

## 12. Providers, adapters and interoperability

A provider can use existing OS drivers and APIs, local IPC, browser capabilities, external protocols or dedicated firmware. Its implementation is not part of the consumer contract.

- A native audio provider can bridge an OS audio subsystem.
- A phone provider can expose an authorized microphone and a Bluetooth-connected speaker.
- A legacy protocol adapter can expose a supported television as a VideoSink.
- A camera simulator or recording can implement the same capture profile, provided it honestly advertises timing and other relevant differences.
- A dedicated embedded platform can implement Firefly and device profiles natively.

Platform permission and user-consent restrictions remain binding. Browser-based providers expose only capabilities actually available in their security context and may cease operating when suspended. Native implementations are an optional optimization, not a requirement for compatibility.

## 13. Security and privacy

Trusted network membership is a prerequisite for connectivity, not blanket trust in every action. Providers MUST independently authorize discovery where required, use, configuration, observation, control and delegation. Sensitive resources such as microphones, cameras, location and keyboard input require narrowly scoped consent and permissions. Replicated tags and capabilities should not expose sensitive information unnecessarily.

All protected I/O MUST use authenticated, confidential and integrity-protected bindings. Providers MUST validate parameters, frame and command sizes, resource limits and session state. They MUST bound concurrent sessions, leases, queued data and hardware consumption. Revocation MUST be enforced by the provider, not only by clients.

Device authorization does not imply node administration, process execution, screen input, file transfer or access to unrelated hardware. An adapter MUST NOT bypass the underlying OS or device security policy. Logging and user-visible activity indicators SHOULD be provided where appropriate; recordings and data already delivered cannot necessarily be revoked.

## 14. Reference use cases

### Media playback across the home

A media application on a server opens an authorized file from a NAS, demultiplexes the media and binds video to a compatible television sink and audio to a stereo connected over Bluetooth to a phone. Its playback controls are a DOM Screen presented on another phone or laptop. Direct compatible media flows and explicit transforms avoid unnecessary re-encoding. Clock synchronization and buffering must be negotiated for separately hosted sinks.

### Continuous mobile interaction

A server process continues running after the desktop compositor disconnects. The user reconnects on a phone and presents the same application Screen. Input, audio and presentation can be rebound without relocating the computation where the application supports it. Loss of connectivity is explicit; offline interaction requires separate support.

### Physical to virtual substitution

A camera-based program uses a simulated source in development and an authorized physical camera in production. Its interface is unchanged; capability differences are negotiated. The simulation must not falsely claim real-world provenance.

## 15. Dynamic resource binding and environments

Applications may declare requirements and provided capabilities. The durable desired process state already allows resource bindings. An example, not a finalized manifest format:

```text
application MediaPlayer {
    requires {
        media: File
        video: VideoSink
        audio: AudioSink
    }
    provides {
        controls: Screen
        playback: PlaybackControl
    }
}
```

A binding selects an authorized resource for a named requirement. A user or orchestrator can negotiate replacement providers. Rebinding may require draining a stream, reconfiguring a codec, restarting a session or handling state loss. Exactly-once handoff or transparent resource migration is not implied.

Generic binding policy, defaults, dependency resolution, resource references, handoff and persistence warrant a separate proposed GPE-004 (Dynamic Resource Binding). A logical personal environment/workspace may warrant GPE-005. These are candidate documents, not dependencies of this proposal or finalized numbering.

## 16. Implementation and acceptance

1. Establish GPE-001 reliable streams and the common capability, session, status and lease contracts.
2. Implement an audio source/sink pair with two interchangeable providers; select a provider by type and capabilities.
3. Implement camera and human input profiles and bridge them to a Screen compositor.
4. Demonstrate a native provider, browser provider where supported and a legacy adapter without requiring consumer API changes.
5. Add advanced media timing, lossy transport, provider-specific arbitration and dynamic resource binding.

Acceptance tests include incompatible format rejection; independent observer sessions; shared/exclusive contention including across resources backed by one device; lease expiry and stale command rejection; restart and hot-unplug; identity non-reuse; denied OS permission; slow consumer isolation; disconnect cleanup; bounded memory; unauthorized stream attachment; provider substitution with explicit capability checking. A cross-node media demo should measure latency, synchronization and recovery rather than assume real-time performance.

This roadmap is an extension workstream, not a change to Glow Phase 1 (identity, peer connectivity and registry synchronization).

## 17. Open decisions and proposed resolution

Deferred: exact Firefly IDL, profile names and versions, capability schema and negotiation, lease error model and token format, arbitration across resource interfaces, clock service, identities of removable hardware, binding and handoff policies, raw storage coherence and accelerator job protocols.

Adopt distributed device capabilities as ordinary Glow resources. Standardize semantic interfaces and provider-authoritative access rather than hardware buses. Preserve interoperability, provider diversity, explicit failure and incremental adoption of legacy platforms. Use Firefly RPC and streams as the common communication model; add profiles independently as needed.
