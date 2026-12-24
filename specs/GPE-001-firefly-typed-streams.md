# GPE-001: Firefly Typed Streams

| Attribute | Value |
|---|---|
| Project | Glow |
| Proposal | GPE-001 (provisional identifier) |
| Status | Draft |
| Category | Protocol Extension |
| Date | 2026-12-18 |
| Scope | Firefly RPC, type system, transport and resource composition |

## 1. Abstract

This proposal introduces `Stream[T]` as a first-class Firefly type representing a unidirectional sequence of values of type `T`. Streams are transferable references, independent of the underlying transport, and need not be registered as Glow resources. Resources provide addressable identity and capabilities; RPC provides discrete operations; streams provide continuous data flows.

## 2. Motivation and scope

Streams unify process I/O, bulk transfer, event subscriptions, registry replication, log access, telemetry, multimedia and distributed processing pipelines. This proposal defines logical semantics, not a finalized IDL grammar, binary encoding or transport implementation. MUST, SHOULD and MAY express normative requirements.

## 3. Type system

`Stream[T]` denotes zero or more values of a serializable Firefly type T. Implementations MUST preserve item boundaries and type compatibility. Streams MAY occur as RPC arguments, results and members of composite values. A stream is unidirectional; duplex communication consists of two streams. `Stream[Bytes]` preserves chunk boundaries but MAY be adapted to a byte-oriented API.

Illustrative IDL:

```text
Watch() -> Stream[Event]
Upload(input: Stream[Bytes]) -> FileInfo
Transform(input: Stream[T]) -> Stream[U]
```

## 4. Identity, references and ownership

A stream reference describes an ephemeral communication endpoint, not the contents of the stream. Its logical descriptor contains a provider identity/locator, provider-scoped stream ID, endpoint role, type identity, delivery contract and authorization material or reference. Providers MUST authenticate and authorize attachment, enforce expiry of unattached handles, and reject incompatible types or policies. Descriptors MUST NOT be treated as globally discoverable resources.

Single-consumer semantics are the recommended default. Copying a serialized descriptor MUST NOT implicitly create a second consumer. Explicit fan-out creates independent subscriptions. Delegation and atomic ownership transfer are proposed extensions: until specified, references MUST NOT be assumed freely delegable. RPC retries must not unintentionally create additional subscriptions; the binding must define idempotency or duplicate handling.

## 5. Lifecycle

Created -> Opening -> Active -> Completed or Aborted. A created stream can expire or be cancelled before attachment. Completion indicates successful end-of-stream; reset indicates failure; cancellation expresses loss of consumer interest. Terminal states are final. Transport loss MUST NOT be reported as successful completion unless completion was established by the binding. Unattached and abandoned streams MUST be reclaimed within bounded time. Streams MAY outlive the initiating RPC, subject to their lifetime contract.

Logical operations: OPEN, ACCEPT, DATA, CREDIT, FIN, RESET, CANCEL. Bindings MAY map these to equivalent native primitives. OPEN failure is reported explicitly. FIN is ordered after all successfully delivered items in reliable ordered mode.

## 6. Delivery and flow control

The default contract is reliable ordered delivery within a live stream session: all items arrive in order or the stream fails explicitly. This is not a durability or exactly-once processing guarantee across reconnects. Lossy ordered, lossy unordered, reliable unordered and latest-only contracts MAY be negotiated later. Lossy ordered means delivered items retain producer order, with gaps permitted.

All implementations MUST bound buffering and provide backpressure or a negotiated overflow policy. A reliable ordered stream MUST NOT silently discard accepted items. Candidate overflow policies are Block, DropOldest, DropNewest, KeepLatest and Reset; dropping is valid only where the delivery contract permits it. Byte-based credits are the recommended portable flow-control mechanism; bindings may use equivalent native mechanisms if they bound application buffering. Maximum item size and framing limits MUST be negotiated or fixed by the binding; large-item progress must not deadlock on credit limits. Each fan-out consumer has independent flow control. Media-specific dependency handling remains above Firefly.

## 7. Transport bindings

Firefly streaming is logically separate from existing UDP/IPv6 RPC on port 5050. RPC establishes or exchanges stream references; a binding carries stream data. Candidate bindings: libp2p streams, QUIC streams/datagrams, WebRTC data channels, local IPC, and an optional future UDP binding. A binding MUST preserve the negotiated contract or reject it; it MUST NOT silently downgrade it. Reliable libp2p streams are the recommended first binding; unreliable media delivery requires a suitable binding or explicit deadline-aware adaptation. Proposed libp2p protocol IDs: `/firefly/rpc/1.0.0` and `/firefly/stream/1.0.0` (illustrative, not allocated). Existing RPC-only implementations need not implement streams; capability detection must precede use.

## 8. Resource model and composition

Stream instances are ephemeral and do not consume Glow resource IDs or cause registry mutations by default. Persistent producers, sinks, transforms and logs MAY be ordinary addressable resources. Address ownership, packet provider and lifecycle dependency remain distinct. A stream descriptor identifies the provider without requiring it to coincide with the RPC resource owner.

```text
resource StreamSource[T] { Subscribe() -> Stream[T] }
resource StreamSink[T] { Consume(input: Stream[T]) }
resource Transform[T,U] { Apply(input: Stream[T]) -> Stream[U] }
resource Tee[T] { Split(input: Stream[T], count: u32) -> List[Stream[T]] }
```

Direct provider-to-consumer transfer is preferred where connectivity and authorization permit; an orchestrator need not carry payloads. A log is persistent storage, while a stream is transfer; logs may expose Read, Follow and AppendMany streaming operations. Replay is a separate capability, not a default stream property.

## 9. Multimedia example

```text
struct VideoFrame {
    timestamp: u64
    sequence: u64
    keyframe: bool
    payload: Bytes
}
resource VideoSource {
    GetMetadata() -> VideoMetadata
    Subscribe() -> Stream[VideoFrame]
    RequestKeyframe()
}
```

Codec configuration, timestamp units, dependency metadata and synchronization belong to the media schema. Browser endpoints can use WebCodecs and libp2p; relays can forward encoded items without decoding. Initial reliable delivery is suitable for validating the model, not a guarantee of interactive latency.

## 10. Security and failure handling

Bindings MUST authenticate peers, protect confidentiality and integrity, authorize stream attachment, validate lengths/types and enforce resource limits. Authorization tokens must be scoped to endpoint role, stream and intended audience where applicable. Providers must bound pending handles, concurrent streams, memory and bandwidth. Cancellation, reset and disconnect must release resources. Resumption and replay require explicit contracts; reconnect does not imply continuation. Delegation, revocation and distributed ownership transfer require further specification.

## 11. Implementation plan

1. Core: generic type, descriptor, reliable ordered framing, lifecycle, authorization, bounded flow control, compatibility negotiation and one libp2p binding.
2. Composition: controlled delegation, direct attachment, sources/sinks, process pipes and log streaming.
3. Browser: browser-compatible RPC binding, WebCodecs video prototype, latency and loss measurements.
4. Real time: negotiated lossy delivery, deadlines, congestion adaptation and fan-out resources.

This extension does not alter the scope of Glow Phase 1 (identity, peer connectivity and registry synchronization).

## 12. Open decisions and acceptance criteria

Open: precise IDL and type identity, descriptor encoding, authentication and capability model, delegation protocol, RPC retry handling, error taxonomy, credit accounting, transport negotiation and resumption. GPE numbering and example protocol identifiers are provisional.

Core acceptance: typed round-trip with item boundaries; empty stream; orderly completion; cancellation and reset; rejected invalid attachment/type; bounded memory with slow consumer; expiry of unused handles; explicit transport failure; rejection of unsupported delivery policy; RPC-only interoperability. Browser prototype should measure latency under packet loss before adding unreliable delivery.

## 13. Proposed resolution

Adopt `Stream[T]` as a first-class Firefly reference type; implement a reliable ordered core before introducing more complex delivery modes. Treat streams as ephemeral, typed data flows and resources as addressable capabilities. Finalize the wire format only after ownership, lifecycle and flow-control semantics are agreed.
