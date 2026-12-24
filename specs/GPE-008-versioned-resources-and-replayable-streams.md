# GPE-008: Versioned Resources and Replayable Streams

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft 0.1 for review · 19 December 2026 |
| Category | Optional resource interface and synchronization library contract |
| Foundation | GPE-001 Typed Streams, Firefly IDL and Type System, Firefly Binary Encoding |
| Related | GPE-004 Dynamic Resource Binding, GPE-005 Personal Computing Environments, GPE-006 Identity, Domains and Authorization, GPE-007 Replicated Resources, Glow Phase 1 Node Protocol and Registry Synchronization |

## 1. Decision

A resource MAY expose an authorized view of its committed state through **Versioned[S, C]**. A consumer can initialize a local copy, catch up from a saved revision and follow subsequent changes. Providers can compact history and replace a missing interval with a coherent snapshot.

**Versioned is strictly observational.** It grants no mutation authority. A change describes an already committed fact. Replaying a change updates a consumer’s local view and MUST NOT invoke the original operation, launch a process, repeat a payment or trigger another effect at the source. Editing, command submission, conflict resolution and offline write reconciliation are outside this proposal.

The central invariant is equivalence. Given the same logical resource, authorized view and revision H, building a snapshot at H and applying a complete replay up to H MUST yield the same observable state. Chunk boundaries, batching and private storage layout can differ.

MUST, SHOULD and MAY express requirements, recommendations and permissions. This draft standardizes observable behavior. Deployment requires published nominal IDs and a compatible GPE-001 stream binding.

## 2. Firefly interface

~~~text
module glow.observation

struct Revision {
    @1 epoch: UUID
    @2 number: u64
}

variant Update[S: Value, C: Value] {
    @1 SnapshotBegin(Revision)
    @2 SnapshotChunk(S)
    @3 SnapshotEnd(Revision)
    @4 Change {
        @1 revision: Revision
        @2 value: C
    }
    @5 CaughtUp(Revision)
}

resource Versioned[S: Value, C: Value] {
    Version() -> Revision

    Read(
        @1 after: Optional[Revision],
        @2 follow: bool = false
    ) -> Reader[Update[S, C]]
}
~~~

S describes **one snapshot chunk**. C describes **one atomic transition** of the view. Both are copyable Firefly values. This initial profile excludes resource references and live endpoints recursively. A resource can describe durable identities using ordinary values and resolve them separately under current authority. The Reader itself is a live endpoint and follows GPE-001 ownership rules.

A resource may inherit a concrete specialization or expose it through runtime interface querying. Generic arguments alone cannot describe how to interpret state. Each resource profile MUST define logical identity, view scope, snapshot assembly, empty state, change application, consistency, limits, authorization and cache policy. The IDL above leaves global declaration and method IDs for tooling to assign and publish once.

### 2.1 Operations

Version returns a committed observation revision available under the profile’s read guarantee. It is an optional optimization for clients of the two-method interface. Calling it before Read is unnecessary. A writer may commit between calls. A consumer MUST NOT record the answer as applied progress unless it already holds the corresponding state.

Read takes an exclusive cursor. Some(R) requests coverage after R. A consumer reconstructing state MUST hold a complete view at R or request None. None and a valid revision numbered zero are distinct.

| after | follow | Initial delivery | After CaughtUp |
|---|---|---|---|
| None | false | Complete snapshot | Clean finish |
| Some(R) | false | Changes after R or replacement snapshot | Clean finish |
| None | true | Complete snapshot | Subsequent changes |
| Some(R) | true | Changes after R or replacement snapshot | Subsequent changes |

A consumer wanting only a live tail may obtain Version and read after it if it deliberately waives reconstruction of earlier state. It MUST still handle snapshot fallback and cannot claim to hold a synchronized view without a base state.

## 3. Revision and identity

An observation cursor consists of the Revision plus its binding context. Persist the logical resource identity, observation profile and authorized view identity alongside the cursor and materialized state. The provider MUST bind epochs to the corresponding observation history. A cursor confers no permission.

Within one such history the initial revision is zero. Each visible transition advances by exactly one. A source transaction that updates several dependent objects SHOULD expose one atomic C containing those changes. An implementation MUST establish a new epoch before its counter would wrap. Compare numbers only within the same scoped epoch. UUID ordering has no meaning.

| Event | Required behavior |
|---|---|
| Restart, compaction or replica change preserving the same view history | Retain epoch and numbering |
| Loss of continuity, discontinuous recovery or incompatible view semantics | Establish a new epoch and rebuild from a snapshot |
| Rebinding to a different resource | Open a distinct local view with None |
| Same epoch, local provider behind the supplied revision | Wait within policy or report Behind. Never replace with older state |
| Earlier epoch verified obsolete by the authority | Send an authorized replacement snapshot or require a fresh read |
| Unknown continuity or conflicting authority | Fail until identity and continuity are established |

A consumer MUST NOT accept an arbitrary epoch change as evidence that a replacement is newer. Verify the authority for the transition, especially after failover. If the binding cannot establish continuity, resolve the resource again before replacing local state.

### 3.1 Filtered observations

The numbers exposed by this profile belong to the authorized view. Hidden mutations MUST NOT create unexplained holes. Providers can maintain a separate contiguous history for a stable view or invalidate that history and require a snapshot when visibility changes. Never send hidden changes for client-side filtering. Even exposing a global counter can disclose private activity.

If neither numbering nor safe snapshot replacement is acceptable, decline this interface for that view. An opaque-cursor profile would require a separately identified contract. The current Revision wire type is fixed.

## 4. Stream protocol

### 4.1 Choosing a cut

At open, authorize the requested view and select a coherent committed observation boundary H under the advertised consistency policy. Pin the data or retain equivalent replay access for the transfer. When follow is true, ensure coverage after H before releasing that boundary. One implementation can register a reader against the committed log at H + 1 while capturing the snapshot at H.

The producer MUST deliver exactly one initial sequence below. An asterisk permits zero or more items. FIN denotes successful GPE-001 stream completion and occupies no Update arm.

~~~text
snapshot = SnapshotBegin(H) SnapshotChunk* SnapshotEnd(H)
replay   = Change(R+1) ... Change(H)
initial  = (snapshot | replay) CaughtUp(H)
finite   = initial FIN
follow   = initial Change(H+1) Change(H+2) ...
~~~

R + 1 denotes the next number in the same epoch. Replay is legal only for a valid supplied R in the same scoped history with R ≤ H and a complete available suffix. If R equals H, replay consists of zero changes. In that case the first item may be CaughtUp(H). If required history has expired, the provider MUST send a snapshot when it can serve the view. A snapshot can also replace a costly replay.

A snapshot always represents the entire view at H. SnapshotBegin and SnapshotEnd MUST agree. Chunks occur in assembly order and cannot be interleaved with changes. Zero chunks represent an empty view where permitted by the resource profile. Replacement removes previously visible entries absent from the new image. A single snapshot MUST NOT be assembled from uncoordinated reads of mutable state.

CaughtUp occurs exactly once. It certifies coverage through H. Concurrent work may already have advanced the source beyond H. It makes no stronger freshness claim than the selected read guarantee. A finite stream MUST end cleanly immediately afterwards. A following stream remains open for later changes until cancellation, explicit termination or failure. A clean close during following ends observation and requires reopening for further coverage.

### 4.2 Live delivery and loss

Each subsequent change MUST advance the verified cursor by one in the same epoch. The producer MUST bridge all visible commits concurrent with initialization. Retaining a durable suffix or subscribing under the same serialization boundary as snapshot capture are both valid strategies. A producer that loses coverage MUST fail explicitly. This draft requires a new Read for a new snapshot or epoch after CaughtUp.

Use reliable ordered delivery with bounded buffers and backpressure. Every item must fit the binding’s item and credit limits. Choose bounded chunks. A change that cannot fit atomically requires a resource-defined bounded representation or a replacement snapshot on a fresh stream. Never split an atomic change into independently visible partial revisions. Limit retained history, per-reader staging and lag. Slow readers may be reset and resynchronized. They MUST NOT silently lose items or indefinitely pin unbounded history.

Replay means reconstruction of state. Compaction may prevent a consumer from observing every historical event. Audit, permanent event delivery and exactly-once processing of external effects require separate contracts.

## 5. Consumer recovery

A durable consumer owns a materialized view and its committed cursor. A reusable library can implement all stream handling around resource-specific functions for beginning staging, adding a chunk, validating a completed image and applying a change.

1. Resolve the intended logical identity, profile and authorized view. Load a matching state and cursor together. Discard an unusable cursor.
2. Open Read and assign the attempt a fresh local generation. Prevent callbacks from superseded attempts from committing.
3. Stage all snapshot chunks separately. Validate the matching SnapshotEnd and CaughtUp. For a finite snapshot, also require clean FIN before installation. For a following snapshot, install at CaughtUp before consuming later changes. Atomically replace the old view and cursor.
4. For replay and live changes, validate the successor relation and application invariants. Commit each change and its cursor together, or batch a contiguous prefix transactionally. A durable prefix survives a failed stream.
5. Check CaughtUp against the reconstructed cursor. For finite reads report successful completion only after FIN. Mark a disconnected follower stale according to its profile, even if its local state is internally consistent.
6. On interruption discard incomplete staging and reopen from the last committed cursor if authorized. Use bounded retry delays. A duplicate, hole, mismatched boundary, unexpected arm or change of epoch inside one read is a protocol failure. Stop that attempt before applying the offending item.

Delivery credit indicates available buffer space. It proves nothing about durable application progress. A new Read may repeat delivered but uncommitted data. Recovery never relies on a previous Reader, transport position or Firefly invocation ID.

### 5.1 Failure and authorization policy

| Condition | Provider or binding behavior | Consumer behavior |
|---|---|---|
| Compacted interval | Supply coherent replacement snapshot | Replace the view atomically |
| Behind or unavailable | Wait within policy or fail explicitly | Retry later or select an eligible endpoint |
| Revoked or denied | Stop disclosure, cancel pending delivery and terminate observation | Stop automatic retries and enforce local cache policy |
| Invalid context or discontinuity | Require verified reinitialization | Resolve authority and request a snapshot when permitted |
| Overflow, disconnect or transfer failure | Signal failure when possible | Reopen from committed state |
| Invalid stream or incompatible schema | Fail closed | Preserve last verified state if policy permits and surface the error |

These are behavioral outcomes. Numeric stream reset codes are left to the binding. RPC failure before endpoint transfer and stream failure after transfer follow their respective protocols. Resource profiles MUST define how callers distinguish retryable failures from denial when necessary. An ambiguous failure never authorizes continued use of privileged cached data.

Authorize Version, Read, snapshot chunks and continued observation according to GPE-006. Reevaluate access when policy changes. If access narrows, terminate the old observation and invalidate the affected cached view before opening a newly authorized one. Revocation cannot recall already delivered bytes. Security-sensitive actions need current authorization independently of cached membership or permission displays.

## 6. Relationship to GPE-007

GPE-007 establishes how replicas agree on authoritative state and which endpoints can serve an operation. GPE-008 establishes how an authorized consumer reconstructs a view of that state. Either capability can be implemented independently.

| Position | Meaning | Example |
|---|---|---|
| Backend position | Internal ordering, including administrative records | Log position 104 |
| Application revision | Committed domain state visible to application logic | Domain revision 43 |
| Observation revision | Authorized projection consumed through Versioned | Household display revision 12 |
| Node registry revision | One node’s resource registration history | Hosting node revision 527 |

A rejected request or membership reconfiguration can advance the backend alone. A hidden domain change can advance the application revision without affecting the display. Implementations MUST NOT substitute one position for another without a defined mapping.

Only committed, applied state may be exposed. A group-aware client verifies the group, history continuity, view and endpoint eligibility before opening a new reader. A direct Firefly reference still identifies one endpoint. A lagging follower cannot claim to be current merely because it emitted CaughtUp. A Current profile requires the read barrier defined by GPE-007. A snapshot profile may serve a coherent older cut subject to the supplied cursor floor.

A single writer and its followers may reuse stream transfer, staged installation and committed-prefix recovery. An internal replication profile must also preserve sufficient backend configuration, checkpoint provenance, retry metadata and recovery position. A public observation stream alone cannot promote a replica, establish quorum or recover undisclosed state. Consensus remains the backend’s responsibility.

## 7. Worked examples

### 7.1 Key-value index

~~~text
variant KVChange {
    @1 Put { @1 key: String  @2 value: Bytes }
    @2 Delete { @1 key: String }
}

resource KVIndex : Versioned[Map[String, Bytes], KVChange] {
}
~~~

Each snapshot chunk contains disjoint keys. Reject a duplicate across chunks. Empty snapshots clear the index. Put replaces the value for a key and Delete removes it. In this example a transition changes one key. A multi-key atomic store would use a batch as C.

A client last committed E:41. The source compacted through 50, captures a snapshot at 57 and deletes key photo at 58 while the reader is receiving chunks.

| Delivery | Consumer progress |
|---|---|
| SnapshotBegin(E:57), chunks including photo | Existing view remains at 41 |
| SnapshotEnd(E:57), CaughtUp(E:57) on a following read | Install complete view at 57 |
| Change(E:58, Delete(photo)) | Remove photo and commit 58 together |
| Disconnect after receiving 59 but before committing it | Reopen after 58 |
| Change(E:59, …), CaughtUp(E:59) | Apply 59 once to the durable view |

If the reader instead disconnects during staging, it resumes after 41. Loss of local storage requires None. If a replacement snapshot at 60 omits photo, replacing the whole view still removes it.

### 7.2 Phase 1 node registry

Each origin corresponds to one versioned history. The aggregate registry has one cursor per origin. Keep the existing per-origin revision vector and verify continuity through the node’s durable identity and history rules. Never manufacture a fresh epoch simply because a link reopened.

| Phase 1 control operation | GPE-008 interpretation |
|---|---|
| Signed heartbeat summary | Discover which origins may need a finite read |
| Sync(after) | Read with follow false under verified origin continuity |
| Begin and indexed chunks | Establish a cut and stage a single origin |
| DeltaBatch | Consecutive changes with individual revisions |
| Validated End and clean completion | Verify the cut and complete the finite read |

This is a semantic mapping. Phase 1 retains its class 03 control records, explicit counts, direct-origin restriction and snapshot installation after clean completion. It requires neither public Versioned endpoints nor a generic Firefly runtime. A compaction fallback replaces only the selected origin. Other origins and local ownership records remain intact.

### 7.3 Existing watches

A GPE-005 Environment provider can expose the same authorized state through Versioned while preserving its existing Watch contract. A GPE-002.1 DOM Screen can use a tree image and ordered patches where its profile supplies stable node identities and bounded updates. Input events and commands remain separate. A filesystem unable to bridge changes during enumeration must invalidate and rebuild its view or decline the contract.

## 8. Conformance and rollout

Start with the key-value model and compare a rebuilt snapshot against a replayed view at every tested boundary. Exercise all four Read modes. Run the same consumer against a single writer and an eligible replacement endpoint.

| Test | Required result |
|---|---|
| Mutation between capture and subscription | Visible exactly once in the reconstructed state or explicit failure |
| Empty initial or replacement snapshot | Complete empty view with correct revision |
| Already synchronized | CaughtUp with no replay items is valid |
| Finite snapshot loses FIN | Previous state and cursor survive |
| Interrupted live snapshot before CaughtUp | No partial state becomes visible |
| Gap, repeated number or mismatched end | Stop before committing invalid data |
| Crash on either side of local commit | Recover matching state and cursor |
| Compaction removes a deletion | Snapshot replacement removes the stale key |
| Same-epoch follower behind client | No rollback |
| Verified discontinuous restore | New epoch and coherent replacement |
| Revocation or view change | Stop old delivery and prevent unauthorized cache reuse |
| Slow consumer | Bounded memory and explicit recovery |
| Endpoint changes during replay | Resume from committed cursor with verified identity and continuity |

Open integration work includes nominal ID publication, stream failure mapping and concrete per-resource limits. GPE-008 introduces no new Firefly packet kind, mandatory node service, replication wrapper or write interface.
