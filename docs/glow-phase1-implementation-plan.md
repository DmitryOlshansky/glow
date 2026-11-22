
# Glow — Phase 1 Implementation Plan

**Status:** Proposed implementation plan  
**Date:** 2026-11-22  
**Parent specification:** [Glow Architecture Specification](glow-architecture-spec.md)

## 1. Goal and boundary

Implement a small, independently runnable Glow node cluster that maintains an **eventually consistent resource registry** under joins, duplicate messages, reconnects, failures, and address conflicts. Every node owns its resource mutations and publishes ordered changes with one monotonic revision counter.

Phase 1 is **control-plane only**: **no TUN interface, IPv6 packet forwarding, DNS, Firefly resource IDL, process execution, or browser runtime**. An HTTP development API stands in for the eventual Firefly control interface. Resource records may initially hold opaque type and tag metadata.

**Definition of done:** A repeatable multi-node test harness proves registry convergence, durable allocations and revisions, admission/conflict handling, and recovery without manual data repair under the specified failure model.

## 2. Proposed implementation shape

Use a compact node with these components:

| Component | Responsibility |
| --- | --- |
| Identity store | Create/load Ed25519 keypair and persisted claimed address |
| Persistent store | Resource ID allocator, owner revision, authoritative records, change history, peer observations and snapshots as needed |
| Registry | Apply owner mutations and replicated changes, emit queryable views |
| Peer manager | `Listen`, `Connect`, trusted keys, handshakes, link lifecycle and reconnection |
| Heartbeat service | Periodic version-vector exchange on every live link |
| Sync engine | Missing-revision detection, delta requests/replies, snapshot fallback, catch-up |
| HTTP API | Development resource CRUD, peer management, state inspection |
| Test harness | Launch N nodes, inject partitions/crashes/replays and assert convergence |

**Suggested engineering default (not a protocol requirement):** build a single-process node with a transactional embedded store (e.g., SQLite) and one peer transport (e.g., WebSocket over TLS), keeping transport and storage behind small interfaces. Additional transports and Firefly control encoding come later.

## 3. Data model and invariants

### 3.1 Durable local state

```text
NodeState {
  public_key
  private_key_reference
  claimed_prefix
  next_resource_id
  local_revision
}

AuthoritativeResource {
  resource_id
  address
  type_metadata
  tags[]
  lifecycle_metadata
  deleted
  last_revision
}

OriginEvent {
  origin_public_key
  revision
  operation       // upsert | delete | address_change ...
  resource_id
  payload
}
```

Persist `next_resource_id`, `local_revision`, the authoritative mutation, and its changelog event **in one transaction**. Clarify allocator semantics (`next_resource_id` = next unused ID), and use a uniqueness constraint on `(origin_public_key, revision)` and `(owner, resource_id)`.

### 3.2 Replicated state

```text
ReplicaState {
  origin_public_key
  highest_contiguous_revision
  resources[]
  retained_events[]      // optional, if relaying deltas
  snapshot_checkpoint    // optional
}

PeerObservation {
  peer_public_key
  claimed_prefix
  last_seen               // advisory, never deletion authority
}
```

The highest applied revision is advanced **only transactionally with** the associated state application. Tombstones prevent out-of-order resurrection. For the initial build, adopt a single replicated event store or equivalent simple representation; avoid premature distributed consensus machinery.

### 3.3 Explicit invariants

- Only the origin node creates authoritative events for its resources.
- Local revision values are strictly increasing and never reused across restarts.
- Resource IDs in a claimed prefix are not reused, including after deletion.
- Replica revisions are contiguous; missing events block advancement.
- Duplicate events are harmless; stale events do not overwrite newer state.
- Disconnection changes reachability, **not** resource existence.
- Provider and lifecycle dependency fields are distinct from address ownership, even if they are minimally implemented in Phase 1.

## 4. Logical protocol (provisional)

Choose an explicit wire format for the prototype, but do not freeze it as Firefly IDL. The following are **message shapes**, not final serialized contracts.

| Message | Important fields | Behavior |
| --- | --- | --- |
| `Hello` / signed first heartbeat | identity, claimed prefix, session challenge/binding, version vector, signature | Authenticate and bind claim to current connection |
| `Reject` | reason (`unauthorized`, `address_conflict`, `invalid_signature`, etc.), conflicting prefixes | Close unaccepted link |
| `Heartbeat` | origin sender, claimed prefix, version vector | Trigger anti-entropy and detect conflict |
| `GetChanges` | origin identity, after revision, limit | Request contiguous events for one origin |
| `Changes` | origin, events, reached revision, remaining flag | Apply in revision order; request next page if needed |
| `GetSnapshot` | requested scope/origins | Fall back on compacted or missing history |
| `Snapshot` | consistent registry state, version vector, checkpoint metadata | Atomically install covered state, then catch up |

Use a bounded page size and message size; include request IDs and error responses. Underlying secure transport identity can complement, but not replace, the verified signed connection claim. A forwarded event must have attributable origin and integrity; for the first milestone, prefer **fetching directly from its origin** where reachable, with relayed deltas/snapshots explicitly treated as a later extension unless authenticated provenance is implemented.

### 4.1 Initial sync algorithm

1. Establish and authenticate a link. Reject a known conflicting address claim.
2. Exchange current version vectors in signed/session-bound heartbeats.
3. For each origin where `peer_revision > local_revision`, schedule a `GetChanges` request.
4. Fetch contiguous pages, validate origin, commit events and revision together.
5. If history is unavailable, request a checkpointed snapshot and catch up from its revision.
6. Repeat after reconnect and periodically while linked; debounce duplicate fetches.

**Important constraint:** heartbeats can advertise third-party revisions that are not directly fetchable from the sender. Either track routes to origin nodes or explicitly allow verified relaying. Start with direct-origin synchronization for the simplest implementation; test topology limitations and document them.

### 4.2 Address conflicts

On peer admission, compare its claimed prefix with known identity-to-prefix claims. If another identity claims the same prefix, reject and return the conflicting claim. Persist sufficient local information so a restart does not forget observed reservations. Do not release claims solely on disconnect.

**Phase 1 proposed behavior:** operator/HTTP API can assign a new prefix to the rejected node, triggering an explicit readdress event and recreation of authoritative resource addresses; automatic address choice can follow. Do not claim a global uniqueness guarantee during partitions without a coordination scheme.

## 5. Development HTTP API (prototype)

Recommended endpoints; exact paths are implementation choices:

```text
GET    /v1/node                     identity, prefix, local revision
GET    /v1/peers                    links and known claims
POST   /v1/peers/connect            connect to endpoint
POST   /v1/peers/listen             optionally configure listener
GET    /v1/registry                 resources, owner, revision, tombstone
POST   /v1/resources                create local authoritative record
PATCH  /v1/resources/{id}           update metadata/tags
DELETE /v1/resources/{id}           emit tombstone
GET    /v1/sync                     version vector, sync status
GET    /v1/events?origin=&after=    inspect event pages
POST   /v1/node/readdress           explicit test/admin action
```

Keep management endpoints bound to loopback or protected by development credentials. Do not make remote management available solely because a peer was authenticated.

## 6. Work breakdown and milestones

### M1 — Node foundation and persistence

**Build:** executable/config, Ed25519 identity load/generation, durable prefix, resource ID allocator, revision allocator, embedded schema, transactional resource create/update/delete, HTTP inspection.

**Tests:** concurrent creates yield unique IDs; crash/restart never reuses an ID or revision; deletion leaves replicated tombstone semantics; migration/versioning of local schema is testable.

**Exit:** one node survives restart with the same identity, resource state, and monotonic counters.

### M2 — Peer transport and trusted handshake

**Build:** `Listen`/`Connect`, one transport, authenticated signed hello/heartbeat with replay protection, allowlist, rejection reasons, peer link state, duplicate-link policy.

**Tests:** authorized join; unauthorized key rejected; changed/signed identity mismatch rejected; replay rejected; simultaneous connections do not produce inconsistent peer state.

**Exit:** two nodes connect and reliably identify each other.

### M3 — Heartbeats and registry deltas

**Build:** version vectors, periodic heartbeats on every link, local event history, paged `GetChanges`/`Changes`, transactional replica application, retry/idempotency, sync diagnostics.

**Tests:** N-node creation/update/deletion propagation; duplicates, delayed delivery and reordered messages; no skipped revision; convergence after forced disconnection.

**Exit:** multi-node registries converge when origin nodes remain reachable.

### M4 — Initial sync, snapshots, and recovery

**Build:** full snapshot for new nodes, consistent checkpoint/version vector, catch-up after snapshot, compaction/fallback policy, startup recovery of authoritative and applied state.

**Tests:** node joins after many mutations; snapshot while writes continue; log gap/fallback; crash during event apply or snapshot installation; reconnect after prolonged offline period.

**Exit:** joining and recovered nodes converge without requiring full indefinite history.

### M5 — Address conflict and readdressing

**Build:** durable observed claims, conflict detection and structured rejection, explicit prefix reassignment, authoritative address changes and registry propagation.

**Tests:** same prefix/different keys rejects; same key reconnects; disconnected reservation remains; readdress reconciles resource records without ID reuse; partition tests expose expected detection limits.

**Exit:** conflicts are discoverable, reproducible, and recoverable through explicit action.

### M6 — Fault-injection suite and Phase 1 release

**Build:** deterministic harness (3–5 nodes minimum), structured logs/metrics, scripted chaos scenarios, repeatable run instructions, documented configuration and assumptions.

**Tests:** randomized create/update/delete, link flap, delayed/duplicated messages, process kill/restart, stale snapshots, conflict injection. Assert convergence plus invariants and report eventual-completion time without promising real-time bounds.

**Exit:** CI consistently passes end-to-end convergence and recovery scenarios; known limitations are documented.

## 7. Acceptance scenarios

| Scenario | Expected assertion |
| --- | --- |
| Fresh 3-node join | All nodes learn resources from each reachable origin |
| Create, update, delete | Final registry state and per-origin revision converge; deletion does not resurrect |
| Concurrent local creates | Each ID is unique and counter persists |
| Duplicate/out-of-order delivery | Applied revision stays contiguous and state converges |
| Link partition and heal | Stale knowledge persists during partition; missed changes appear after reconnection |
| Authority process crash | Restart retains identity, prefix, resource IDs, revision and log integrity |
| Replica crash during apply | No applied-revision advance without committed changes |
| Snapshot during writes | Checkpoint plus replay reaches current authoritative state |
| Different keys, same prefix | Known address conflict rejects admission with useful details |
| Readdress after conflict | Old address registrations are withdrawn and new ones converge |
| Unauthorized peer | Connection rejected without propagating registry state |

Do not require **instantaneous convergence**. Specify a finite test wait bound based on heartbeat/retry settings and fail the test if convergence has not occurred by that deadline.

## 8. Engineering decisions to make before coding

These are intentionally not architectural commitments yet:

1. **Language/runtime and build tooling** for the first node.
2. **Embedded storage** and transaction model (SQLite recommended as a candidate).
3. **First link transport** (WebSocket-over-TLS or QUIC recommended as candidates).
4. **Prototype encoding** (e.g., CBOR, protobuf, or JSON for debugability).
5. **Node prefix test allocation**, collision simulation, and readdress mechanics.
6. **Snapshot integrity/provenance** and whether replicas may relay authoritative events.
7. **Change-log retention** thresholds and fallback to snapshots.
8. **Peer allowlist management** and replay/session binding.

An engineering decision record should state each selection and its tradeoffs before the relevant milestone begins.

## 9. Operational diagnostics

At minimum expose: node identity/address, trusted/connected peers, peer claimed prefixes, local revision, version vector, outstanding sync requests, sync lag by origin, snapshot/checkpoint revisions, event-store size, resource count/tombstone count, and conflict/rejection counters. Emit structured messages for admission, mutation, sync completion, snapshot installation, and recoverable errors.

## 10. Out-of-scope exit gates

Do **not** expand Phase 1 to include: TUN setup, packet-forwarding, DNS answering, external KV server, Firefly IDL compilation, process launching, package loading, log factories, CLI shell, browser workers, or pub/sub. Model fields may reserve space for later concepts, but no Phase 1 acceptance criterion should depend on implementing them.

**Next milestone after Phase 1:** native packet routing and `RegisterExternal` with an external KV resource (Phase 2).
