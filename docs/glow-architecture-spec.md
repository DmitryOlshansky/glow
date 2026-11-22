
# Glow Architecture Specification

**Status:** Draft 0.2  
**Date:** 2026-11-22  
**Scope:** System architecture and node protocol; resource interfaces and Firefly IDL deferred.

## 1. Purpose and principles

Glow is a decentralized overlay network of nodes, each acting as a router for IPv6-addressed resources exposed through **Firefly RPC over UDP port 5050**. Nodes maintain an eventually consistent registry of resources while higher-level services are implemented outside the node core. Glow spans native environments and web browsers and permits existing applications to participate through a TUN interface.

Principles:

- **Uniform resource addressing:** resources have IPv6 addresses in a node-owned namespace.
- **Minimal core:** node responsibilities are identity, peer connectivity, routing, registry replication, resource registration, and process supervision; application services remain resources.
- **Node-local authority:** each node is the sole authority for mutations to its own resources.
- **Eventual consistency:** peers reconcile registries after disconnection or partition.
- **Portable execution:** local delivery mechanisms vary by platform without changing resource semantics.
- **Convention over configuration:** URI, package, and process conventions minimize custom settings.

This specification defines logical requirements, not the complete Firefly resource interface language, serialization, or package format.

## 2. Conceptual model

A **node** has a persistent Ed25519 identity, a claimed IPv6 node prefix/address, a monotonically increasing local resource ID allocator, a local authoritative resource registry, and a replicated view of other nodes' registries. Nodes form an authenticated overlay using supported links such as libp2p, WebSocket, QUIC, or TLS-based transports.

A **resource** is an IPv6-addressable endpoint supporting Firefly RPC on UDP 5050. A resource has an address, type/interface metadata, optional hostname tags, and a lifecycle record. A resource can be provided by a native external program, a supervised process, a browser worker/iframe, or an internal node endpoint.

Three relationships are deliberately **distinct**:

1. **Address ownership:** the node whose namespace contains the resource address and which authoritatively edits its registry record.
2. **Packet provider:** the local endpoint/process receiving packets for that resource; the provider mapping may be local-only.
3. **Lifecycle dependency:** an explicit relation determining whether resource existence depends on a process, factory, or another resource. Providing a resource does not automatically imply ownership or cascading deletion.

A resource's network address is initially **location-bound** to its owning node. Resource migration with stable identity is out of scope. Tags can offer discoverable names but do not themselves guarantee continuity after readdressing.

## 3. Identity, addresses, and allocation

- The node identity is its **Ed25519 public key**; the corresponding private key MUST persist across ordinary restarts.
- Each node claims an IPv6 namespace. The allocation of bits between cluster, node prefix, and resource ID is deferred to the addressing specification.
- A new resource address is derived from the node prefix plus a fresh **atomically incremented resource ID**. IDs MUST NOT be reused within the same namespace, including following crashes.
- Node addresses are reserved and MUST NOT be reassigned merely because a node is suspended, disconnected, or unavailable.
- If distinct public keys claim the same address, the connection MUST be rejected with conflict information. The affected node is expected to choose a new address and reconnect.
- A prefix change changes associated resource IPv6 addresses. The node MUST update local routing and publish corresponding removals/additions. Processes MUST be notified; external TUN clients SHOULD monitor address changes and adapt.
- A durable mapping from identity to address reservations and the address-conflict resolution policy require precise design; a peer's view may be incomplete during partitions.

## 4. Resource registry and lifecycle

Each node maintains a local authoritative set of resource records and a replicated, eventually consistent view of other nodes' records. A logical registry record includes:

| Field | Meaning |
| --- | --- |
| Owner | Authoritative node identity |
| Resource ID | Monotonic ID within the owner's namespace |
| IPv6 address | Routable resource address |
| Type | Firefly resource interface/type descriptor |
| Tags | Set of DNS hostnames |
| State | Active or deleted/tombstoned |
| Revision | Owner-assigned registry revision |
| Provider | Local delivery association, not necessarily replicated |
| Lifecycle dependency | Explicit relationship, separate from provider |

Every registry-visible creation, metadata update, or deletion advances the **owner's single monotonic revision**. Deletions MUST be represented by revisioned tombstones or equivalent events so replicas can discard stale state. A provider's unexpected exit does not implicitly define resource deletion; the lifecycle policy makes that determination.

Core registration mechanisms:

- **RegisterExternal:** allocates a fresh resource address for a legacy endpoint and arranges packet delivery through the native node's TUN interface.
- **ProvideResource:** allocates a fresh address and maps packet delivery to a requesting local process or endpoint.
- **CreateProcess:** establishes a process resource/desired process definition under node supervision; exact RPC contract is deferred.

Resource operations MUST atomically persist allocation and authoritative registry changes. Access control for management operations is separate from peer admission.

## 5. Overlay links, admission, and routing

Nodes expose `Connect` and `Listen` facilities and establish links over supported transports. The node protocol must not depend on a specific transport. Connection setup includes a **signed heartbeat** carrying Ed25519 identity, claimed address, and synchronization summary. The receiver verifies peer identity, checks its allowlist/admission policy, rejects known address conflicts, and starts regular heartbeats after acceptance. The handshake MUST bind authentication to a fresh session/challenge to prevent replay.

Every node periodically sends heartbeats on **all active links**. A heartbeat advertises its node identity/address and its known per-origin registry revisions.

Routing uses the destination IPv6 resource namespace to identify its owner. Local destinations are delivered to the local provider; remote destinations are sent over overlay links toward the owning node. Initial versions may support only simple directly reachable peers; arbitrary multihop routing requires route selection, loop prevention, and failure handling to be specified. Discoverability of a resource does not prove reachability.

Native nodes expose an IPv6 TUN interface, enabling ordinary legacy applications to send Firefly UDP packets. Browser nodes cannot use TUN or native UDP directly; they transport equivalent logical packets via browser-compatible links and worker/iframe message channels. Local process-node communication may use Unix sockets or equivalent platform primitives.

## 6. Registry replication and recovery

### 6.1 Authority and version vectors

Each origin node assigns **one strictly increasing revision** to every change in its own resource registry. This provides total ordering per origin and avoids general-purpose concurrent-write conflict resolution: **only the owning node edits a resource's authoritative record**.

Every node maintains a version vector `V[origin_identity] = highest contiguous applied revision` for changes it knows. Heartbeats carry this vector; it is a synchronization summary, not a global transactional clock.

### 6.2 Anti-entropy protocol

On receiving a heartbeat that advertises `remote V[o] > local V[o]`, a node requests changes for origin `o` after its last applied revision. The response includes ordered changes and a corresponding reached revision. A peer with a retained copy may serve changes; authoritative provenance and integrity need verification.

A receiver MUST apply changes idempotently, in origin order, without skipping gaps, and MUST advance `V[o]` only after the corresponding state has been committed. If the needed delta is unavailable or too large, the peer may transfer a snapshot associated with a consistent version vector. A newly joined node obtains a full snapshot (equivalent to starting with revisions of zero) and then incrementally catches up.

Snapshot transfer MUST permit catching up changes that occur concurrently with transfer. History may be compacted when a viable snapshot/replay strategy exists; the long-term policy for replicated history retention is deferred.

### 6.3 Failure requirements

The protocol MUST tolerate duplicate/out-of-order messages, reconnects, partial transfers, partitions, tombstones, and ordinary restarts. A restarted authority MUST NOT reuse revisions. A node with lost authoritative state MUST NOT silently resume at an earlier revision under the same identity without a defined recovery/epoch procedure.

Partitioned nodes retain stale registry entries but do not assume that unreachable owners' resources have been deleted. Given retained authoritative state, connectivity, and completed exchanges, replicas must eventually converge.

## 7. DNS discovery and tags

A Glow cluster has a registered domain. Resource **tags** are hostnames under that domain; multiple resources may share a tag. Every node serves DNS queries using its local replicated registry, responding with multiple **AAAA records** for matching IPv6 resource addresses (not A records, which represent IPv4).

Different nodes may return temporarily different answers during propagation. TTL, delegation, name normalization, and stale record semantics are deferred to the DNS specification. The Glow registry remains authoritative for richer resource metadata; DNS provides a standard address-discovery projection.

## 8. Node control and security

Every node offers a Firefly point-to-point control interface. An initial development HTTP interface may be provided in Phase 1. The logical control surface includes `Connect`, `Listen`, `RegisterExternal`, `ProvideResource`, and `CreateProcess`, plus lifecycle/query operations to be defined in the Firefly control IDL.

Security boundaries are distinct:

1. **Peer admission:** which Ed25519 identities may form overlay links.
2. **Control authorization:** who may create/delete resources or change node settings.
3. **Resource authorization:** who may invoke resource methods.
4. **Execution authorization:** who may launch code or request capabilities.

Authenticated peer status MUST NOT alone grant management or process-execution privileges. Delegation, resource capabilities, and browser sandbox policies are deferred. Production transports require appropriate confidentiality and integrity protections.

## 9. Programs, supervision, and durable desired state

A **process** is a special resource describing a program to run under node supervision. Programs are distributed as directories or ZIP archives containing a conventional multi-platform layout (a “fat binary”). `CreateProcess` accepts a program URI; a node may resolve HTTP, Glow, or other supported schemes. URI query parameters supply startup configuration; for Glow URIs they are exposed to the application through environment variables according to a future convention.

**Accepted lifecycle distinction:**

- **Desired process state is durable and declarative:** program URI, configuration, resource bindings, dependency graph, and restart policy are persisted as definitions.
- **Actual running state is ephemeral:** PIDs, worker instances, transport sessions, and transient health state are recreated by reconciliation after startup or failure.

A node reconciles desired state with observed state and can run a startup graph of dependent processes. Dependency ordering and readiness are separate: a process may need a dependency to become ready, not merely to start. Process definitions and their relationships to provided resources require their own specification.

## 10. Web runtime

A native Glow node can run a **web server application** as a supervised process. The application receives a folder resource and serves its applications and a root web shell over HTTP. The shell supports finding, launching, and uploading applications/files.

ZIP archives are traversable as folders: a URL path of the form `app.zip/path-to-resource` resolves into archive contents without manual extraction. A browser loading the shell runs a **web node** that joins Glow using browser-compatible networking and hosts web apps in workers/iframes as supervised logical processes. Browser traffic is carried using message channels rather than native TUN sockets.

## 11. Initial resource ecosystem (interfaces deferred)

Initial legacy resources include **KV store, filesystem, clipboard, and TTY**. Later resources include **GUI surface, WebView, sound, and WebGPU**. Resources must be definable via the separate Firefly IDL/resource specification; this document does not prescribe method signatures.

Agreed broad semantics to preserve for that future work:

- **Files** are random-access, not pipes or sockets; `pread`/`pwrite`-style calls accept explicit offsets, with clients maintaining their own cursors.
- **Directories** expose entry-indexed reads and relative-path opening, rejecting `.` and `..`; open directories can serve as capability-like folder arguments in place of whole filesystems.
- **Log[T]** is an append-only, optionally prunable indexed sequence. `first()` and `last()` expose valid offset bounds. Reads beginning before `first()` account for missing entries against requested size; reads beyond `last()` return the remaining available entries. Detailed boundary and indexing semantics are deferred.
- **LogFactory[T]** creates and is responsible for Log[T] resources via resource creation.
- **Pipes/streams** are distinct from files and logs. Pub/sub, log tailing/subscriptions, and batched stdout/stderr-to-log delivery remain open.

A separate **legacy CLI shell** needs only a node IPv6 bootstrap address, is not registered as a resource, and offers simple Firefly method calls with undecorated address literals.

## 12. Architectural invariants

1. An authoritative resource record is mutated only by its owning node.
2. A resource ID is never reused in its node prefix.
3. Each owner uses a strictly increasing, durable revision sequence for registry changes.
4. Replicas apply per-origin updates in order and do not advance over missing revisions.
5. Deletion is a replicated revisioned event, not inference from disconnection.
6. Address ownership, packet provider, and lifecycle dependency remain independent concepts.
7. A known conflicting claim by a different node identity prevents peer admission.
8. Peer connectivity does not imply authorization to perform management operations.
9. Desired process state survives ordinary restarts; observed process state need not.
10. A connected set of nodes eventually converges if required origin data/snapshots remain available and exchanges complete.

## 13. Delivery roadmap

| Phase | Deliverable | Exit condition |
| --- | --- | --- |
| **1. Registry core** | Identity, persistent allocator/revisions, HTTP development API, `Connect`/`Listen`, signed handshakes, heartbeats, registry changes/snapshots, conflicts, recovery; **no TUN or packet forwarding** | Resource changes converge after join, deletion, restart, partition/reconnect, and address conflict |
| **2. Native routing** | TUN interface, packet forwarding, `RegisterExternal`, external KV server | Firefly packets reach the correct KV provider across nodes |
| **3. CLI shell** | Unregistered IPv6 Firefly shell | Remote methods callable by address |
| **4. Tags and DNS** | Tag registration/replication, per-node DNS AAAA replies | Discovery reflects replicated registrations and deletions |
| **5. Storage resources** | External filesystem, folder/file operations, Log[T] and LogFactory[T] | Remote file and log operations work through standard resource semantics |
| **6. Supervised processes** | `CreateProcess`, packages, provider channels, durable desired-state reconciler; KV migrated to process | Programs start/restart and provide reachable resources |
| **7. Application resource** | Clipboard sharing process | Multi-resource process lifecycle validated |
| **8. Web environment** | Web server process, ZIP folder serving, browser shell/node, worker/iframe apps | Browser resource clients/providers participate in Glow |
| **9. Extensions/hardening** | Pipes, pub/sub, log tailing, stdout/stderr logging, multihop, capabilities, operational reliability | Semantics specified and validated by compatibility/failure tests |

**Phase 1 detail:** see [Glow Phase 1 Implementation Plan](glow-phase1-implementation-plan.md).

## 14. Deferred documents and unresolved decisions

Future specifications: Firefly IDL and RPC encoding; resource interface catalog; addressing/routing; registry wire protocol and snapshot provenance; node control operations; tags/DNS; program packaging/supervision; security/capabilities; browser runtime.

Open decisions include:

- Exact IPv6 namespace layout and node address allocation/change procedure.
- Whether node address reservations have a single durable witness or rely on eventual conflict discovery.
- Snapshot and log retention, authenticating relayed deltas, recovery from lost owner history.
- General multihop routing and link-selection policy.
- Lifecycle dependencies and deletion cascade policy.
- Startup graph schema, readiness, restart policies, and package/URI conventions.
- Pipes, pub/sub and subscriptions; precise log boundary behavior.
- Resource access control and delegated execution rights.

Implementation choices that decide these questions MUST be documented explicitly rather than presented as pre-existing architectural agreements.
