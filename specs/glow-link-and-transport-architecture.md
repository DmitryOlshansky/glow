# Glow Link and Transport Architecture

**Draft 0.1 · 19 December 2026**

| Item | Definition |
|---|---|
| Scope | Node-to-node connectivity, link management and packet carriage |
| Initial transport providers | Secure WebSocket and libp2p |
| Dependencies | Glow Architecture §§3–6, Firefly RPC and Packet Framing §§1–3, Firefly Binary Encoding §3.1 |
| Status | Proposed architecture and framing profiles. Admission and registry codecs remain separate integration work |

## 1. Architectural contract

A Glow network is a graph of participating nodes. A **link** is a bidirectional path between the local node and exactly one authenticated, admitted remote Glow node. Both endpoints participate in the Glow node protocol, including heartbeat exchange and registry reconciliation. A browser node may initiate every connection and still be a full participant.

A **transport provider** establishes and operates a path. A **peer** is a persistent Glow node identity. A peer can have zero, one or several active links. A **route** identifies the next Glow peer for a destination. The link manager chooses how to reach that peer. The local packet provider receives traffic for a resource owned here. These roles remain distinct.

Only participating nodes appear as vertices. Infrastructure internal to a transport, including any relay used by libp2p, is opaque to Glow. This specification defines no relay role, relay registry entries or relay protocol. A configured WebSocket listener terminates at a participating Glow node.

A persistent connection has no effect on Firefly invocation identity. Firefly retains only outgoing calls and provider execution and duplicate entries. No RPC session, method alias negotiation or per-call transport handshake is introduced.

MUST, SHOULD and MAY express requirements, recommendations and permissions. Protocol names, limits and timer defaults below are proposed for this draft.

## 2. Responsibilities and routing

| Component | Decision |
|---|---|
| Registry and addressing | Which node owns this destination namespace? |
| Local delivery | Which local process or endpoint receives this resource’s packets? |
| Router | Is the destination local, directly reachable, reachable through an installed route or unreachable? |
| Link manager | Which eligible link to the selected next peer should carry this packet? |
| Transport provider | How is that link established, framed, backpressured and closed? |
| Firefly runtime | Which invocation is pending, and is retry safe? |

The baseline requires local and directly connected delivery. A router MAY use a separately specified forwarding profile. That profile must define route validation, source provenance, hop-limit handling, loop prevention and failure behavior before transit traffic is enabled. Registry knowledge alone never installs a transit route. A WebSocket connection to a home server gives immediate access to that server’s resources. Access through it to a third node requires an authorized route.

Native TUN clients and browser clients use the same logical packets. TUN and browser-local message channels are local attachment mechanisms. They do not consume remote link identities.

## 3. Provider interface

The following pseudocode describes a local asynchronous API. It implies no Firefly method IDs or new remotely callable resources.

~~~text
Endpoint = WebSocket(url) | Libp2p(peerId, addresses)
PeerTarget = { expectedNodeId, endpoints[] }

TransportProvider {
    listen(endpoint) -> Listener
    connect(endpoint, deadline) -> Candidate
}

Listener {
    accept() -> Candidate
    close()
}

Candidate {
    transportEvidence()
    sendRecord(bytes) -> QueueResult
    receiveRecord() -> bytes | Closed | Failure
    writable()
    close(reason)
}

Link {
    localLinkId, provider, remoteNodeId, state
    maxPacketBytes, queuedBytes, lastHeartbeat, estimatedRtt?
    sendPacket(ipv6Packet) -> QueueResult
}
~~~

A Candidate is a transport path awaiting admission. Only the node core may promote it to a Link. The provider reports authenticated transport evidence and applicable limits. The core validates the association between that evidence and Glow identity. Provider-specific identifiers never replace the persistent Ed25519 public key used as NodeId.

Implementations MUST support the operations appropriate to their environment. An outbound-only browser provider may return Unsupported for listen. Closing a listener stops new accepts without revoking existing links. Closing a candidate or link is idempotent and wakes blocked operations. A local link ID distinguishes concurrent paths and successive connections, remains local and MUST NOT identify a remote resource.

Endpoints are reachability hints. Obtain them from configuration or an authorized discovery source. Validate the expected identity independently of URL, DNS result, libp2p PeerId and network location. Connections initiated through discovery without a pinned NodeId still require explicit admission policy. Nodes MAY implement either provider or both. Direct connectivity requires a common usable provider.

## 4. Establishment, admission and lifecycle

~~~text
Connecting  -> Admitting -> Active <-> Suspect
Active      -> Draining  -> Closed
Suspect     -> Draining  -> Closed
Any live state           -> Closed on fatal failure
~~~

1. The initiating side selects a permitted endpoint. The accepting side applies pre-authentication connection and work limits. Establish the provider channel and verify the selected Glow protocol version.
2. In Admitting, exchange only bounded admission control records. Each side verifies a fresh authenticated proof for the peer and the architecture’s signed heartbeat carrying its identity, claimed namespace and per-origin revision summary. Bind proofs to this channel, both roles, fresh challenges and the selected protocol. A captured signed heartbeat alone is insufficient.
3. Check expected identity, admission policy, namespace conflicts and compatible packet limits. Reject a different identity claiming an already known namespace. Report an authenticated conflict where permitted. Do not repair a conflict by silently remapping resource addresses.
4. Exchange acceptance under the authenticated binding. Activate only after local checks and peer acceptance. Send acceptance before data on the ordered channel. A failed or unsupported admission profile closes the candidate. A link MUST NOT carry application packets or registry content before admission.
5. On activation, expose the link symmetrically to the router, schedule regular signed heartbeats and reconcile registry gaps. The original dialer and listener have identical packet privileges, subject to policy.

The admission profile must define canonical signed bytes, challenge exchange, channel binding, acceptance, rejection and limits. Use established secure channel implementations. A binding that cannot prove the required association MUST fail closed. For browser WSS, do not assume script access to a TLS exporter. The chosen admission profile must provide a browser-available proof mechanism. TLS server validation alone cannot authenticate the connecting Glow node.

All active links, including standby paths, carry heartbeats. Keep liveness per link and committed version vectors per origin. A heartbeat on one link never revives another. For an advertised revision above the local contiguous revision, coordinate outstanding reconciliation by origin across links. Apply ordered updates idempotently and advance revisions only after commit. A failed transfer can resume from committed state on another link. Never merge revision counters from different origins into a single clock.

Suggested independent local defaults are a 10-second heartbeat interval, Suspect after 30 seconds without a valid heartbeat, and closure after 60 seconds. Use monotonic time. A fresh valid heartbeat may restore a suspect link before closure. A draining link accepts no new data, flushes within a bounded deadline and closes. On revocation or integrity failure close immediately. A browser suspended longer than the interval may need to reconnect and reconcile.

Reconnection creates a fresh candidate. Apply bounded exponential backoff with jitter per endpoint and limit parallel dials. A path failure never removes authoritative registry entries or changes ownership. Revoking a peer must invalidate every link to that peer.

## 5. Common records

A record is one nonempty sequence of octets. Both providers deliver ordered records in each direction while the link survives. Transport writes and reads need not align. The record discriminator is the first octet.

| First octet, hex | Record | Remainder |
|---|---|---|
| 01 | Admission | One admission profile message |
| 02 | Heartbeat | One signed heartbeat |
| 03 | Registry | One bounded registry protocol message |
| 60–6f | Data | Complete IPv6 packet **including** that first octet |
| All other values | Reserved | Reject |

IPv6 begins with the version nibble 6, leaving the low nibble available for the packet’s original traffic class. No Glow type byte precedes an IPv6 packet. In particular, a receiver MUST accept a valid first octet of 6f. Control records have a one-byte class followed by a nonempty payload. Admission includes its initial signed heartbeat inside class 01. Class 02 is for subsequent heartbeats. The control classes define carriage only. Their inner codecs must be fixed by matching node protocol profiles before deployment.

The draft record ceiling is **65,575 bytes**, including the discriminator and excluding transport framing. This accommodates the 40-byte IPv6 header and a normal 65,535-byte payload. Jumbograms are excluded. Both ends must support a minimum IPv6 packet size of 1,280 bytes. Admission establishes the smaller advertised data limit. Use the record ceiling for control records and apply stricter profile limits before decoding. Large registry snapshots must be divided into bounded registry messages.

Validate IPv6 version, minimum size, declared payload length and exact record length. A zero payload length permits only the 40-byte packet in this profile. Apply source-namespace checks and destination policy before delivery. In direct mode the source must belong to the authenticated peer’s authorized namespace and the destination must be local. Account for unregistered callers using authorized node addresses. Reject unauthorized transit. Validate logical UDP lengths and checksums at the IP/UDP boundary before passing a complete datagram to Firefly.

Never concatenate packets, pad a short record or pass a truncated suffix to Firefly. A provider must bound buffering, including WebSocket message reassembly and libp2p length prefixes. An empty record, unknown class, illegal class for the current state or invalid record framing closes the path. Drop malformed or unauthorized IP packets without forwarding them. Rate-limit repeated violations. Never interpret a rejected packet as another record class.

## 6. Initial provider bindings

### 6.1 Secure WebSocket

Use a configured wss URL, for example wss://home.example.org/glow, and require selection of the WebSocket subprotocol **glow.link.v1**. The URL path is deployment-specific. Require successful TLS validation. Browser-facing listeners must enforce their configured Origin policy alongside node authentication.

One complete WebSocket binary **message** carries exactly one common record. A message may span multiple WebSocket frames. Deliver it only after bounded reassembly. Reject text messages, empty messages and subprotocol mismatch. WebSocket ping, pong and close frames remain provider operations. They cannot substitute for signed Glow heartbeats.

Account for both application queues and provider buffering. Browser implementations SHOULD set binary delivery explicitly and use buffered byte counts to stop accepting more work above a high-water mark. If the platform buffers an entire message before application inspection, enforce ingress limits at the sending endpoint or gateway where possible and check size immediately on delivery. Do not claim a browser-side preallocation bound that the API cannot enforce.

### 6.2 libp2p

Open a reliable bidirectional protocol stream using **/glow/packet/1.0.0**. Each accepted protocol stream defines one candidate. Reuse an admitted stream for many datagrams in both directions. Concurrent streams to the same peer are independent candidates subject to admission and local limits. Never open a new stream for each RPC.

Frame every common record as follows.

~~~text
VarUInt(recordByteCount) || record
~~~

Use shortest unsigned LEB128 as specified by Firefly Binary Encoding. The count excludes its own prefix. Reject zero, overlong representations and counts above 65,575 before allocating the body. The ceiling permits at most three prefix bytes. Parse incrementally across arbitrary read boundaries and consume all complete records in a read. EOF within a prefix or body is truncation. Discard the partial record and close the link. End of either direction ends the bidirectional link.

Verify the expected libp2p PeerId where configured and validate its association with the admitted Glow identity. A transport-internal path change preserving the authenticated stream is invisible to Glow. Loss of that stream requires a fresh candidate, even if a lower-level connection survives. Closing a Glow stream need not close an underlying connection shared with other protocols.

## 7. Selection, queues and failures

The router selects a next peer before link selection. Filter that peer’s links by admission, security policy, state, packet limit and available capacity. Prefer Active links. By default use Suspect links for recovery probes only. Never fall back through a weaker trust policy. A direct libp2p link and a WebSocket link are equivalent candidates at this layer.

The initial policy SHOULD keep a healthy current link unless another shows sustained improvement. Compare observed queue delay, round-trip time, failure rate and configured cost. Treat missing measurements as unknown. Do not infer directness or speed from the provider name. Keep a stable local tie-breaker to avoid oscillation. Each direction may select independently. Avoid striping a single ordered flow across links by default. There is no ordering guarantee between links.

| Send outcome | Meaning | Permitted action |
|---|---|---|
| Accepted | Provider owns the complete record in a bounded queue | Release caller buffer. Delivery remains unconfirmed |
| WouldBlock | No bytes accepted | Try another eligible link or wait within a deadline |
| TooLarge | No bytes accepted | Try a capable link or report the size limit |
| Closed | No bytes accepted | Remove link and select again |
| NoRoute | No eligible route | Report unreachable or wait under bounded caller policy |

Queue admission MUST be atomic for one record. After acceptance a partial write or disconnect gives an uncertain delivery outcome. Do not transparently resend accepted records on a new path. A provider must finish an in-progress record or close the stream. Never splice its remainder onto a new link. Reserve capacity for control work and bound per-peer and global memory. Scheduling cannot bypass bytes already queued on an ordered channel.

For an uncertain RPC, the Firefly caller decides whether to retry under its deadline, retry horizon and operation semantics. Preserve the complete Firefly bytes, source and destination addresses and ports, and authenticated caller context. A link ID is never part of the duplicate key. Notifications receive no automatic retry. A reliable channel confirms neither remote execution nor durable duplicate suppression. Endpoint transfer and stream resumption require their own contracts.

## 8. Worked packet and verification

For a compact Log[u64].Append(300) call with ID 42, the Firefly spec supplies 24 bytes. With no IPv6 extension headers this yields 72 bytes including UDP and IPv6. The example uses documentation addresses 2001:db8::1 and 2001:db8::2, source port 40000 and destination port 5050.

~~~text
60 00 00 00 00 20 11 40
20 01 0d b8 00 00 00 00
00 00 00 00 00 00 00 01
20 01 0d b8 00 00 00 00
00 00 00 00 00 00 00 02
9c 40 13 ba 00 20 c7 8b
2a 00 00 00 00 00 00 00
8c 0e e9 15 d3 4e 8e 3e
2c 01 00 00 00 00 00 00
~~~

WebSocket delivers those bytes as one binary message. libp2p prepends 48 hex, the VarUInt encoding of 72, for 73 bytes. Totals exclude underlying security, multiplexing and carrier overhead.

| Case | Expected result |
|---|---|
| Parameterless compact call, no IPv6 extensions | 16 Firefly bytes, 64 WebSocket payload bytes or 65 libp2p stream bytes |
| Unit reply under the same conditions | 8 Firefly bytes, 56 WebSocket payload bytes or 57 libp2p stream bytes |
| One 128-byte record | libp2p prefix 80 01 |
| Maximum record | libp2p prefix a7 80 04 |
| Prefix 00, 80 00 or a8 80 04 | Reject before body allocation |
| Two records in one stream read, or one split at every possible byte | Deliver exactly two or one complete records respectively |
| Same peer connects through both providers | Two admitted links, one peer and one registry view |
| Data arrives before admission or a stale admission proof is replayed | No delivery. Close candidate |
| Another identity claims a known namespace | Reject admission and preserve existing route |
| Preferred path dies after request execution, before reply | Safe retry uses original invocation identity on alternate path. A surviving duplicate entry replays the reply |
| Last path disappears | Peer unreachable, registry retained, reconnect independently |
| Reconnection after partition | Fresh admission and reconciliation from committed per-origin revisions |

## 9. Integration boundary

Implementations can test packet framing, link selection and failure behavior against an admitted mock peer immediately. Interoperable deployment still requires pinned admission and registry message codecs, browser-compatible channel authentication, namespace allocation and policy configuration. General multihop routing, packet compression, link-local address aliases, dedicated bulk channels and stream migration are outside this baseline.

### References

- Glow Architecture, persistent identity, namespace ownership, peer admission and registry synchronization.
- Firefly RPC and Packet Framing, draft 0.1, logical datagrams, invocation identity and duplicate suppression.
- Firefly Binary Encoding, draft 0.1, VarUInt.
- [RFC 6455, The WebSocket Protocol](https://www.rfc-editor.org/rfc/rfc6455) and the [WHATWG WebSockets Standard](https://websockets.spec.whatwg.org/).
- [libp2p connections specification](https://github.com/libp2p/specs/blob/master/connections/README.md).
