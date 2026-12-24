# Firefly RPC and Packet Framing

**Draft 0.1 · 19 December 2026 · Glow**

Companion to *Firefly IDL and Type System* §9–10, *Firefly Binary Encoding* draft 0.1 and the Glow architecture specification.

## 1. Contract

Firefly RPC exchanges typed datagrams between independently addressed resources and callers. The first datagram may invoke any supported operation. A parameterless compact call occupies **16 bytes**. Its successful Unit reply occupies **8 bytes**.

The only RPC state is an outgoing invocation until completion and a provider entry for execution and duplicate suppression. Implementations MUST NOT require an RPC handshake, a session identifier, a peer sequence history, a negotiated dispatch table or a teardown exchange. A local ID allocator needs no peer coordination. Routing, authorization and live stream state belong to their own layers.

MUST, SHOULD and MAY express requirements, recommendations and permissions. This document proposes the kind assignments, error numbers and timing defaults for interoperability testing. All examples count Firefly bytes only.

## 2. Logical datagram

One logical datagram contains exactly one packet. The Glow native binding uses IPv6 and UDP destination port 5050 for requests and cancellations. The caller selects a source port and need not register a resource. Replies reverse the logical address and port pairs, including the addressed resource as the reply source. Browser and local bindings MUST preserve equivalent addressing, origin information and packet boundaries.

The datagram boundary supplies the packet length. There is no outer Firefly length, resource address, version, checksum, argument count or session field. The transport binding identifies this wire format and supplies integrity and caller context as required by the deployment. An IPv6 address, selector or invocation ID alone proves no authority.

A binding MUST specify its maximum complete datagram size and detect truncation. Discard truncated datagrams before decoding. A lost suffix can otherwise resemble a legitimate older record. Senders MUST fit a packet within the binding limit or fail locally. A binding may reassemble below RPC if it delivers a complete datagram. This draft defines no RPC fragments, concatenated frames or partial responses. Use a typed stream for bulk data when supported.

## 3. Header

Every packet begins with one little-endian u64. Bit 0 is the least significant bit. The first seven wire octets carry ID bits 0–55. The final octet carries ID bits 56–60 in its low five bits and the kind in its high three bits.

~~~text
MASK = 0x1fff_ffff_ffff_ffff
word = (u64(kind) << 61) | id
id   = word & MASK
kind = word >> 61
~~~

Validate the ID before packing. Implementations must preserve all 64 bits, including in browser bindings. JavaScript implementations can use BigInt or two 32-bit words.

| Kind | Name | ID | Bytes after header |
|---:|---|---|---|
| 0 | CALL | Any | Selector8, method actuals, argument body |
| 1 | RETURN | Nonzero | Result body |
| 2 | ERROR | Nonzero | One VarUInt error code |
| 3 | CANCEL | Nonzero | Empty |
| 4 | CALL_EXTENDED | Any | MethodId16, declaring TypeId, method actuals, argument body |
| 5–7 | Reserved | — | Discard entire datagram |

IDs range from 0 through 2⁶¹−1. Zero in either call kind requests a notification. All other defined packets require a nonzero ID. No kind currently assigns semantics to a stream or transport extension. A new interpretation of an existing kind requires a distinct binding or version discriminator.

## 4. Calls and results

### 4.1 Dispatch

CALL carries the eight selector octets from IDL §10 in digest order. Do not reverse them when writing the little-endian header. CALL_EXTENDED carries the original 16 method ID octets in published order and one canonical TypeId of the concrete declaring interface, including its type arguments. Both forms are available on the first invocation.

Resolve inherited methods through the original declaring interface after substitution. A compact selector with multiple local targets MUST fail before execution. A locally unique selector cannot detect every mismatch between independent schemas. Strict callers MUST use extended dispatch unless a trusted association already verifies the compact mapping. Extended dispatch requires no online discovery.

The declaration determines the number and order of method-level actuals. Each type argument is a canonical TypeId. Each constant argument is 70 hex followed by a VarUInt. Validate constraints and substitute before decoding the remaining bytes as the bounded argument record body B defined in the binary encoding specification. No additional record length is present. Apply the record suffix and omission rules even for an older declaration with zero known parameters.

For example, Log[u64].Append selects the resource specialization through its selector. LogFactory.Create[u64] uses the factory selector followed by 09 hex for its method argument.

### 4.2 Replies

A successful invocation returns RETURN with the original ID and B of the declared result type, bounded by the remainder of the datagram. Unit occupies zero bytes. A declared Result[T,E] uses RETURN for both Ok and Err. ERROR reports an RPC failure. There is no additional success flag, selector, result TypeId or acknowledgement.

The caller MUST match the ID, both logical endpoints and the expected authenticated responder context where available. Consume the entire body under the pending signature. Ignore malformed, unrelated, late and duplicate replies. Only the first valid terminal reply completes the pending call. An implementation MUST remove the pending entry atomically with completion, including local timeout or abandonment.

### 4.3 Notifications

A zero-ID call creates no pending invocation or duplicate entry. The provider MUST send no reply, including on failure. The runtime MUST NOT retry it automatically. Delivery may occur zero, one or multiple times. A CALL_EXTENDED notification begins with seven zero octets followed by 80 hex.

Only operations whose contract explicitly permits notification delivery and whose result is Unit may be invoked this way. The provider silently drops other zero-ID calls. A Unit return alone does not grant permission. The permission can be published in operation metadata pending IDL syntax. Notifications MUST NOT carry live endpoint transfers in this profile.

## 5. Invocation identity and lifecycle

A caller SHOULD choose a random nonzero starting point in the 61-bit space at process startup and allocate sequentially across outgoing calls, skipping zero. Coordinate allocation across all senders sharing a logical source endpoint. Never reuse an ID while an earlier request, cancellation, cached entry or reply for the same key can still be active. On exhaustion use a fresh, distinguishable source endpoint or fail allocation. Random initialization reduces accidental collisions after restart without guaranteeing uniqueness.

The provider key comprises the following tuple.

~~~text
(caller address, caller port, resource address, resource port,
 authenticated caller or delegation context if available, invocation ID)
~~~

Use stable logical identities across retransmissions. Physical routes may change. The method selector and kind are deliberately outside the key. Switching method, changing arguments or switching dispatch form under the same ID is a conflict. CANCEL refers to the same key and is handled separately.

### 5.1 Caller

Before sending, retain the destination, local endpoint, original Firefly bytes, expected result schema, deadline and completion target. A retry sends exactly the same Firefly bytes with the same logical endpoints and caller context. A transport may refresh its own security envelope. A new ID always denotes a new invocation.

On timeout after possible transmission report **outcome unknown**. An error known to precede transmission can instead report local failure. The RPC deadline limits caller waiting. It does not impose a remote execution deadline. Separate invocations have no execution ordering guarantee.

### 5.2 Provider

After origin checks and admission control, atomically look up or reserve the key before executing application logic. Compare the entire original call packet byte for byte or use an equivalent collision-resistant comparison. Preserve adequate evidence for the lifetime of the entry.

| Entry and arriving call | Required behavior |
|---|---|
| Absent, capacity available | Reserve, resolve, validate, authorize and invoke at most once for this entry |
| Executing, identical | Suppress duplicate. The original execution supplies the reply |
| Completed, identical | Replay the saved terminal packet if disclosure is still authorized |
| Same key, different packet | Drop the conflicting call and preserve the original entry |
| No capacity to honor retention | Drop before execution |
| Entry expired or lost | The caller may be indistinguishable from a first-time sender |

A conflict MUST NOT generate a competing terminal reply under the original ID. Implementations SHOULD record it locally. Before execution, reserve sufficient capacity for the entry and a bounded response. Store the terminal packet before sending it, including RPC errors. Do not evict an active entry to admit a different call. Under memory pressure prefer dropping new work to losing promised duplicate protection. If disclosure is revoked, suppress replay without re-executing the operation.

An entry remains active while execution or its effects can still be in progress. Keep the terminal entry for the configured retention interval after completion. A duplicate does not extend its lifetime. There is no reply acknowledgement or per-peer idle timer.

### 5.3 Retry and retention profile

For an initial interoperable profile this draft proposes the following values. They are deployment assumptions shared by configuration, with no fields on the wire.

| Parameter | Proposed value |
|---|---:|
| R, latest permitted retry measured from first send | 30 s |
| D, maximum lifetime of a delivered request copy assumed by the profile | 30 s |
| W, minimum terminal retention measured from completion | 60 s |

Require W ≥ R + D. A request first sent at time zero can have its last retry sent by R and delivered by R + D. Even a provider completing immediately must still recognize that copy. Retain the entry through the inclusive boundary. Use monotonic elapsed time. No synchronized clocks are required. W alone is insufficient to determine safe ID reuse since execution and delayed replies can outlast the caller.

Use bounded exponential backoff with jitter and respect transport congestion limits. Stop retransmitting on completion, cancellation, the local deadline or the retry horizon, whichever comes first. A caller may wait longer without retransmitting. If delivery lifetime cannot be bounded, the timing profile provides only best-effort suppression. No UDP lifetime bound is assumed by the wire format.

**Execution guarantee.** Duplicate suppression holds while all copies reach the same surviving entry. A restart, provider migration, independent replicas or excessive delay can cause execution to repeat. A retry may even receive a pre-execution rejection from a replacement provider after an earlier copy succeeded. For effects that cannot tolerate repetition, disable automatic retries unless the deployment preserves the necessary state or the application uses durable operation identifiers. Disabling retries alone cannot prevent network duplication. Firefly provides no exactly-once guarantee.

## 6. Cancellation

CANCEL consists of the header alone. Only the original caller context may cancel. A matching executing entry receives a best-effort cancellation signal. Repeated signals are harmless. An unknown or completed entry ignores CANCEL. A cancellation arriving before the request creates no entry and may have no effect.

There is no reply to CANCEL itself. The original call still has at most one terminal packet per entry. Return ERROR(Cancelled) only if the provider can establish that cancellation prevented the effect. If the operation completed, return its ordinary result. If the effect cannot be determined, report OutcomeUnknown. A caller may stop waiting locally without evidence of remote cancellation.

## 7. RPC errors

ERROR contains exactly one shortest-form VarUInt. Zero is invalid. Unknown nonzero codes complete the call as an unrecognized RPC failure with uncertain outcome. No text or details follow the code in this draft.

| Code | Name | Meaning for the responding execution |
|---:|---|---|
| 1 | UnknownMethod | No eligible operation |
| 2 | AmbiguousSelector | Multiple compact targets. No dispatch occurred |
| 3 | InvalidArguments | Invalid actuals, constraints or value encoding |
| 4 | UnsupportedType | Required schema or specialization unavailable |
| 5 | AccessDenied | Authorization rejected |
| 6 | Cancelled | Cancellation prevented the effect |
| 7 | ResponseTooLarge | Result exceeds the binding limit. Effects may have occurred |
| 8 | OutcomeUnknown | Provider cannot establish the outcome |
| 9 | InternalError | Runtime failure. Effects may have occurred |

Providers MAY conceal resource or interface existence under disclosure policy. A caller that receives AmbiguousSelector may retry in extended form **as a new invocation with a fresh ID** when it is safe to do so. Silence never establishes a selector collision. Do not switch modes automatically after a timeout.

## 8. Defensive decoding and transfer ownership

Discard packets shorter than eight bytes, reserved kinds, invalid zero IDs, malformed control packets and unauthenticated traffic where authentication is required. Never answer a reply, cancellation or notification with an error. For a malformed nonzero request send an error only when the return route is trustworthy, the key can be admitted and disclosure policy permits. Bound packet sizes, decoder work, concurrent invocations, response amplification and cached bytes.

A binding carrying Reader[T] or Writer[T] must make ownership transfer safe under byte-identical replay, dropped responses, cancellation and skipped record extensions. Retransmitting a packet cannot create a second endpoint. Replaying a cached response cannot transfer ownership twice. The transfer binding must clean up unclaimed descriptors. If these conditions cannot be met, reject endpoint-bearing calls before application execution. Stream data and flow control have separate lifetimes and framing.

## 9. Wire examples and conformance

Hexadecimal octets below use the declarations and selector vectors from IDL §2 and §10. Line breaks have no wire significance. Each block contains one complete datagram.

### 9.1 Log[u64].Append(300), ID 42

The request is 24 bytes. The fixed-width u64 argument occupies eight bytes.

~~~text
2a 00 00 00 00 00 00 00
8c 0e e9 15 d3 4e 8e 3e
2c 01 00 00 00 00 00 00
~~~

The successful Unit response is eight bytes.

~~~text
2a 00 00 00 00 00 00 20
~~~

A cancellation for that pending invocation would be eight bytes.

~~~text
2a 00 00 00 00 00 00 60
~~~

### 9.2 LogFactory.Create[u64]("events"), ID 43

The compact request is 24 bytes.

~~~text
2b 00 00 00 00 00 00 00
d0 88 97 58 6a 69 60 42
09 06 65 76 65 6e 74 73
~~~

An illustrative AmbiguousSelector reply is nine bytes.

~~~text
2b 00 00 00 00 00 00 40 02
~~~

The extended request uses fresh ID 44 and occupies 49 bytes.

~~~text
2c 00 00 00 00 00 00 80
ff ee dd cc bb aa 99 88 77 66 55 44 33 22 11 00
e0 10 21 32 43 54 65 76 87 98 a9 ba cb dc ed fe 0f
09 06 65 76 65 6e 74 73
~~~

A successful response returning the illustrative resource address 2001:db8::1 occupies 24 bytes.

~~~text
2c 00 00 00 00 00 00 20
20 01 0d b8 00 00 00 00 00 00 00 00 00 00 00 01
~~~

### 9.3 Boundary cases

| Input or event | Expected outcome |
|---|---|
| ff ff ff ff ff ff ff 3f | RETURN with maximum ID. Valid for a pending Unit result |
| 00 00 00 00 00 00 00 20 | Invalid zero-ID RETURN. Drop |
| 01 00 00 00 00 00 00 60 00 | CANCEL with trailing byte. Drop |
| 01 00 00 00 00 00 00 40 81 00 | Non-minimal error code. Drop |
| 01 00 00 00 00 00 00 a0 | Reserved kind 5. Drop |
| Duplicate arrives during execution | One execution and one terminal entry |
| Lost reply followed by identical retry during retention | Replay byte-identical terminal packet |
| Same key with changed argument | Drop conflict without disturbing original |
| Correct ID from wrong resource | Ignore and keep waiting |
| Provider restart with lost entry | Repetition possible. No cross-restart guarantee |

## 10. Scope of the draft

The baseline fixes the common header and call framing independently of binding-specific packet limits. The timing profile, error registry and notification permission mechanism remain proposals for review. Deployment security, durable application deduplication, large-message transport and live endpoint transfer descriptors require their own contracts. No such extension may make a preliminary RPC exchange mandatory for ordinary calls.
