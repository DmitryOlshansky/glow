# Glow Phase 1 · Node protocol and registry synchronization

**Consolidated design draft 0.2 · 19 December 2026**

This document refines the registry and peer protocol in the Glow Architecture Specification and the original Phase 1 Implementation Plan. It incorporates GPE-001 Typed Streams, the Firefly type and encoding drafts, GPE-007 Replicated Resources and the Glow Link and Transport Architecture. It proposes a synchronization contract and implementation order. The original documents remain unchanged.

## 1. What we are building

A Glow node owns a set of resource addresses and publishes an ordered history of changes to their descriptions. Other nodes maintain local copies. A user can create a resource on a laptop, close the laptop, change resources on a server and reconnect. Once each authority is reachable again, both nodes should agree about every resource, including those deleted while apart.

**Heartbeats tell us which history is missing. A stream delivers that history. A durable revision tells us where to begin again.**

Phase 1 proves this with independently running nodes and a protected development HTTP API. The deliverable is a converging registry under joins, concurrent edits at different owners, disconnects, crashes and address conflicts. A registry entry establishes neither current reachability nor permission to use a resource.

| Concept | Lifetime and purpose |
|---|---|
| Node identity | Persistent Ed25519 public key. Identifies the authority across restarts and address changes |
| Namespace claim | Associates an IPv6 prefix with an identity. Known reservations survive disconnects |
| Link | One authenticated path to another participating node. Several paths may coexist |
| Origin | Node whose authoritative history is being copied |
| Revision | Position in one origin’s history. Zero represents the empty initial state |
| Version vector V | Highest contiguous revision durably represented locally for each origin |
| Synchronization stream | Temporary, bounded transfer of one origin’s state on one admitted link |

The registry replicates resource descriptions and deletions. A file’s contents, an application’s internal state and any GPE-007 replica group history have their own contracts. A resource’s address owner, local packet provider and lifecycle dependency remain distinct. Link loss changes connectivity. Only an authoritative mutation changes the registry.

## 2. Durable state and the commit rule

Persist the identity and key material, namespace claims, allocation high-water mark, local revision, authoritative records, retained events, replica records and committed version vector. Retain the tombstones or equivalent deletion information required for recovery. Keep link health, advertised peer vectors, transfer IDs and stream credit ephemeral.

For each visible local creation, metadata change or deletion, commit the allocation if applicable, updated record or tombstone, next revision, immutable event and local vector entry in one transaction. Publish only after commit. Never reuse an allocated address or a published revision. Serialize concurrent mutations at the owner. A provider exit produces a deletion only if lifecycle policy calls for it.

For a replica of origin O, V[O] = n means that the visible records for O incorporate all mutations through n, either by replay or by an installed snapshot. Commit the records and V[O] atomically. Bytes read, stream completion, a peer’s advertised revision and a flow-control acknowledgement cannot advance V.

An ordinary restart reloads these values. If an authority loses its history or rolls back, stop publishing under that identity until explicit recovery restores continuity or a new identity is provisioned. Do not silently reset the counter. A lower peer advertisement never rolls a replica back.

## 3. Establishing and maintaining a peer

1. Connect or listen through secure WebSocket or libp2p. Both ends are participating Glow nodes. Transport-internal relays have no Glow role.
2. Follow the link admission contract. Verify fresh channel-bound proofs, signed initial heartbeat, expected identity, admission policy and namespace claim before exposing registry contents. Reject stale proofs, unauthorized keys and conflicting known claims.
3. Exchange signed heartbeats on every active link. Each advertises the sender’s identity, claim and committed per-origin revisions. Trigger comparison immediately on admission, on a newer summary and periodically for repair. Coalesce change-triggered summaries to reduce latency.
4. Schedule at most one receiving transfer per origin across all links. Different origins and opposite directions can progress independently. Give each transfer a fresh local generation so stale callbacks cannot commit after replacement.

**Direct-origin rule for Phase 1.** Only O serves authoritative data for O. If B advertises V[A] = 90 to C and C has 75, C records the gap and seeks an admitted link to A. Until then C reports “waiting for origin” and stays at 75. A connected chain A–B–C alone cannot guarantee convergence. Future third-party service needs independently verifiable origin provenance. Transport authentication of B alone cannot supply it.

Reject a different identity claiming a known occupied prefix and return permitted conflict information. Preserve reservations across restarts. Allow explicit administrative readdressing. Persist the new claim and publish withdrawals of old resource addresses and additions under the new prefix in the same continuing owner history. Require fresh admission under the new claim. If a previously accepted conflict surfaces after a partition, quarantine ambiguous addresses pending resolution. Do not infer global uniqueness from a local check.

## 4. One typed operation for catch-up

The proposed operation is expressed in Firefly-style pseudocode. Its receiver is the authenticated origin’s registry. The examples describe semantics and omit published IDs and concrete record definitions.

~~~text
resource Registry {
    Sync(@1 after: u64) -> Reader[RegistryItem]
}

variant RegistryItem {
    @1 Begin { @1 through: u64  @2 mode: SyncMode }
    @2 SnapshotChunk { @1 index: u64  @2 records: List[ResourceRecord] }
    @3 DeltaBatch { @1 first: u64  @2 changes: List[Change] }
    @4 End { @1 through: u64  @2 count: u64 }
}
~~~

The caller passes its committed V[O] as the exclusive cursor. The sender selects and pins a consistent cut H at open. Each stream has a finite target and exactly one mode. H may be below the latest revision if the sender bounds a replay window, but must advance the cursor when newer data is available. If after exceeds the authority’s head, report HistoryMismatch and investigate continuity.

| Mode | Selection | Ordered contents |
|---|---|---|
| Delta | Complete interval (after, H] is retained and economical | Begin, zero or more DeltaBatch items, End |
| Snapshot | Initial bootstrap or the required history is missing or too expensive | Begin, zero or more SnapshotChunk items, End |

When after equals the current head, an empty delta is valid. An unknown origin at revision zero has empty initial state. A snapshot of a previously populated origin may legitimately contain zero live records. Each mode ends with End followed by clean stream completion. End.count counts individual changes or live records, excluding envelope items. End.through must equal Begin.through. Reject mixed modes, stale transfers, overflow, data after End or incomplete framing. A matching count checks completeness within this protocol and provides no independent proof of origin.

A bounded stream replaces repeated page requests while retaining batching. It has a testable completion point and consumes no idle subscription state. Writers continue committing beyond H. After completion, immediately compare the new cursor with the highest known target. If caught up, wait for the next summary. A future Follow(after) operation could keep a reader open for low-latency updates while retaining the same durable cursor and heartbeat repair.

### 4.1 Applying a delta

Each nonempty batch contains consecutive revisions starting at first. A change creates or replaces a complete resource description or deletes an address. Verify origin, namespace history, bounds and operation validity. Ignore already committed replay without applying its effects twice. Reject conflicting evidence for the same retained revision. If the first unseen revision is greater than V[O] + 1, stop and reopen from V[O]. Never advance across a gap.

Commit each validated contiguous batch and its final revision together. Check the current generation and expected cursor inside the transaction. On completion verify that the transmitted interval covers exactly (after, H], the count equals H − after and V[O] equals H. A failure after a batch commit leaves that verified prefix available for the next request.

### 4.2 Installing a snapshot

Read a consistent image of **one origin** at H. Stream all live records at that cut in canonical address order, with consecutive chunk indices starting at zero. Stage them outside the visible registry. Reject duplicates, invalid ownership, malformed records or revisions above H. Bound staging storage and clean abandoned generations after restart.

Only after End, count validation and clean completion may the receiver atomically replace O’s entire visible partition and set V[O] to H. Recheck the generation and original cursor before switching. Preserve every other origin and local allocation and claim state. A record absent from the complete image disappears. This is how a long-offline replica learns about a deletion whose tombstone has already been compacted. Merging live rows alone would resurrect stale resources.

A full network bootstrap consists of independent origin snapshots and catch-up streams. There is no global simultaneous cut. The sender preserves a replay path after H while the snapshot is in flight, with a bounded catch-up grace period. If retention pressure exhausts that guarantee, restart from a newer consistent image. Keep the last usable snapshot and its required history until a replacement is ready.

### 4.3 A disconnect during synchronization

| Event | Visible receiver state |
|---|---|
| Phone has server revision 41. Server advertises 57 | 41 |
| Server has compacted revisions through 50. It opens a snapshot at 57 | 41 |
| Server deletes a photo resource at 58 while the phone stages chunks | 41 |
| Phone validates and installs the complete snapshot | 57 |
| Next summary reports 60. Phone commits changes 58 and 59 | 59, deletion visible |
| WebSocket fails before 60. Phone opens Sync(59) over libp2p | 59 |
| Phone commits revision 60 | 60 |

Had the first link failed halfway through the snapshot, the phone would have discarded staging and reopened from 41. No transferable stream handle, RPC invocation ID or transport offset has to survive.

## 5. Carrying the stream in Phase 1

Use the GPE-001 reliable ordered Reader contract internally. The receiving node reads items, the origin writes them, and cancellation or failure ends that transfer. Phase 1 can implement this contract over the existing node control channel before implementing generic Firefly endpoint transfer.

| Common record | Use |
|---|---|
| 01 | Admission and initial signed summary |
| 02 | Subsequent signed heartbeat summaries |
| 03 | Registry stream operations multiplexed by transfer ID |
| IPv6 data | Outside the Phase 1 acceptance criteria |

Proposed class 03 operations are Open(after, initialCredit), Item, Credit, Finish, Cancel and Reset(reason). Each carries a request ID scoped to the link and initiating side. Never reuse it on that link. Begin accepts an open. Reset rejects it or reports failure. Finish follows End. Closing a link fails all its unfinished readers. Late records for retired transfers cannot affect a new generation.

Use one complete registry operation per record. Secure WebSocket uses a binary message. The libp2p packet stream supplies the existing VarUInt record length. Keep each encoded operation including its class byte within the link’s control limit. Bound individual resource metadata so one record can always fit. Reject oversize mutations before local publication. Limit heartbeat vectors to the supported deployment size until paged summaries are defined. Never truncate a vector silently.

Charge Item credit by complete encoded record bytes. Provide initial credit sufficient for the largest permitted item. Replenish after bounded staging or commit frees capacity. Reserve control queue capacity for heartbeat, credit, cancellation and reset. Apply per-peer quotas, fair scheduling and idle timeouts. A slow receiver must neither block authoritative writes nor force unbounded history retention. Terminate an over-budget transfer explicitly and allow later recovery.

The stream is a registry protocol running over admitted links. It introduces no Firefly RPC session. Exact admission proof bytes, operation tags, metadata schema, numeric limits and control payload encoding must be fixed in a versioned interoperability profile before independent implementations exchange these messages.

## 6. Implementation and acceptance

| Step | Build | Evidence required |
|---|---|---|
| 1. Durable owner | Transactional allocator, log, tombstones, snapshots and loopback HTTP management | Concurrent creates and crash injection preserve allocation and revision invariants |
| 2. Admission | WebSocket first, signed claims and heartbeat vectors, conflict diagnostics | Reject unauthorized, replayed and conflicting claims. Readdress and reconnect successfully |
| 3. Delta reader | Class 03 operations, credit, per-origin scheduling and batch commits | Duplicate and gap injection, concurrent writes, cancellation and restart preserve contiguous progress |
| 4. Snapshot reader | Consistent cuts, bounded staging, atomic replacement and compaction | Empty snapshot, deleted rows, interrupted install and writes during transfer converge |
| 5. Second path | libp2p binding and simultaneous links | Kill either path mid-transfer. Reject stale callbacks and resume from committed state |
| 6. Cluster harness | Reproducible partitions, failures and reconciliation | Compare each replica’s live rows and committed cursor with its authority after quiescence |

Keep the original protected HTTP development surface for peer connect/listen, local CRUD, explicit readdressing, registry inspection, event history and sync status. Expose claimed prefixes, link state, vectors, lag, blocked origins, transfer mode, cut, credit, staged bytes, retained history floor, resets and rejection reasons. Peer admission alone grants no administrative access.

Run a three-node full mesh with changes at all owners, then partition one node, delete records, compact history, crash and restart during recovery, and heal. Assert eventual equality for every origin within a test deadline derived from heartbeat, retry and transfer limits. Repeat with a chain and verify the missing direct origin remains explicitly blocked until a direct path is added. Test a lost authoritative store separately and require refusal to publish a regressed history.

**Exit criterion.** After writes quiesce, each authorized replica converges without manual database repair given eventual direct access to every required authority, available history or snapshots, and enough time and capacity to finish transfers. Administrative address conflict resolution remains explicit.

Defer TUN and packet forwarding, DNS, production resource invocation, a general stream runtime, browser execution, process supervision and application-level replication. Phase 2 can add native packet routing and RegisterExternal once the registry and recovery invariants hold.
