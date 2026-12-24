# GPE-009: Editable Resources

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft 0.1 for review · 19 December 2026 |
| Category | Optional resource interface and offline editing library contract |
| Foundation | GPE-008 Versioned Resources and Replayable Streams, Firefly IDL, Binary Encoding and RPC |
| Related | GPE-004 Dynamic Resource Binding, GPE-006 Identity, Domains and Authorization, GPE-007 Replicated Resources |

## 1. Decision

An application may expose **Editable[Command, Reply]** to accept an ordered batch of commands against an expected revision. Success commits the entire batch and returns one typed reply per command. Clients can assign durable object identities before contacting the provider, so later offline edits can refer to an object whose creation is still pending.

A command requests an action. A reply records its outcome for the submitting actor. A GPE-008 change describes the resulting committed transition for an authorized observer. These three types can differ. Replaying a change MUST never resubmit a command.

An application can implement Editable and Versioned together, expose either independently, or expose neither. The interface does not automatically make arbitrary operations safe offline. This draft specifies strict optimistic concurrency within one logical resource. Distributed transactions, automatic merge rules, collaborative text algorithms and irreversible external actions require additional application contracts.

MUST, SHOULD and MAY express requirements, recommendations and permissions. Interface declarations below use the proposed Firefly IDL. Global nominal and method IDs remain to be assigned and published by tooling.

## 2. Firefly contract

~~~text
module glow.editing

struct EditId {
    @1 id: UUID
}

struct EditReceipt[Reply: Value] {
    @1 id: EditId
    @2 revision: glow.observation.Revision
    @3 replies: List[Reply]
}

variant EditError {
    @1 Conflict(glow.observation.Revision)
    @2 HistoryChanged
    @3 InvalidCommand {
        @1 index: u64
        @2 code: VarUInt
    }
    @4 IdentityCollision {
        @1 index: u64
    }
    @5 AccessDenied
    @6 EditIdMismatch
    @7 LimitExceeded
    @8 ReconciliationRequired
}

resource Editable[Command: Value, Reply: Value] {
    Apply(
        @1 id: EditId,
        @2 expected: glow.observation.Revision,
        @3 commands: List[Command]
    ) -> Result[EditReceipt[Reply], EditError]
}
~~~

Revision is the exact nominal type from GPE-008. Command and Reply are copyable values. They exclude live endpoints and resource references recursively. Use application object IDs for durable links. A returned identifier conveys no authority.

A resource profile MUST publish the command and reply types, command-to-reply mapping, object ID scope, revision scope, retry guarantee, validation codes, batch limits and relevant authorization policy. It MUST identify how a caller obtains a valid base revision. A standalone Editable implementation may provide a resource-specific read method.

## 3. Typed replies and atomic batches

A batch MUST contain at least one command. Execute commands in list order against a single tentative state. Each command sees the tentative results of earlier commands. Check authority and invariants according to the resource contract, including dependencies on state hidden from the client. A command cannot confer permission on itself by editing tentative state.

For a successful batch of N commands, replies MUST contain exactly N elements in the same order. Element i records command i’s result at its point in the batch. Subsequent commands may change the same object. A profile with several command kinds SHOULD define matching reply variants. A command without a payload uses a payload-free arm. A resource with no reply payloads may specialize Reply as Unit, preserving the logical count.

The receipt identifies the batch and the revision after the entire commit. A state-changing batch advances the edit revision exactly once. A successful no-op preserves it. A no-op has no authoritative effect apart from associated outcome bookkeeping. An observer sharing that revision scope sees one atomic transition for a state-changing batch and no transition for a no-op.

A failed batch publishes no state change, partial success or partial reply list. Command indices in errors are zero-based. A client detecting a malformed receipt, mismatched ID, impossible revision or incompatible reply arm MUST treat the outcome as uncertain. Never submit the edit again with a fresh ID merely because the reply could not be decoded.

Providers MUST bound command count, decoded work, request size, reply size and retained outcome storage. Ensure the entire receipt can be stored and delivered under the supported binding before committing. A datagram-size failure after commit leaves the client uncertain. Splitting one atomic batch into multiple RPCs changes its semantics and requires explicit application approval.

## 4. Identities and offline references

| Identity | Scope | Reuse rule |
|---|---|---|
| Firefly invocation ID | One RPC attempt and its packet retries | A later RPC may use a different invocation ID |
| EditId | One immutable submission by an actor to a logical resource | Preserve across retries. A revised submission gets a fresh ID |
| Object ID | One logical application object in a declared namespace | Preserve across renames, moves, retries and ordinary rebases |
| Revision | One position in a scoped history epoch | Compare only within the verified scope and epoch |

The offline creation profile MUST accept client-generated IDs in creation commands. Prefer nominal wrappers around independently generated UUIDs. Generate and persist the object ID before recording any dependent intent. The provider MUST validate namespace, uniqueness and creation rights. A successful creation preserves the submitted ID. The provider may allocate separate storage keys, addresses or display names and return them in typed replies.

A fresh creation claiming an existing or reserved ID fails with IdentityCollision, subject to disclosure policy. A matching retry of the original creation returns its saved receipt. Never interpret a collision as proof that an earlier edit succeeded. IDs referenced by offline clients MUST NOT later denote unrelated objects. A provider can retain reservations or incorporate an immutable generation into the identity.

When a genuine collision requires a new ID, rewrite the unsubmitted dependency graph atomically. Preserve IDs in immutable submissions and resolve their outcomes first. A permanent rejection of a creation blocks dependent commands until the application repairs or discards them. Independent edits may proceed if the application preserves their intended ordering and dependencies.

Server-assigned values are also supported. If an operation depends on a value known only from a reply, defer that dependent submission until the receipt is durable. No implicit substitution of earlier replies into later commands occurs. Client-generated IDs let a single batch create and reference an object without a preliminary round trip.

## 5. Concurrency and the commit boundary

Strict matching compares both epoch and number at the authoritative serialization point. A provider MUST NOT silently weaken the precondition, merge a stale request or substitute the latest revision. Concurrent incompatible state-changing batches against the same revision cannot both succeed. Independent resources have independent commit boundaries.

The provider performs the following logical steps under a transaction or equivalent ordered commit mechanism.

1. Authenticate the actor, establish the target and scope, and check admission and disclosure rights. Reject malformed or oversized input before application execution.
2. Locate an existing outcome by logical resource, stable actor context and EditId. Serialize concurrent attempts for that key. Compare the immutable request, including the specialization, scope, expected revision and ordered command values. If identical and disclosure remains authorized, return the recorded outcome. Reject conflicting reuse.
3. For a new edit, verify current mutation authority, history continuity and expected revision. A stale base produces Conflict. An obsolete epoch produces HistoryChanged. Do not compare revision numbers across epochs.
4. Evaluate the entire batch in isolation, validate the resulting state and construct all replies. Check the final receipt and observation transition against their limits.
5. Atomically persist state, revision, replayable change or equivalent reconstructible transition, and durable outcome. A terminal application rejection admitted to the edit journal records its outcome without advancing the resource revision. A failure to persist the decision MUST NOT be reported as a successful commit.
6. Only after commitment may a receipt or observation become visible. Either may arrive first.

The decisive ordering is **recognize a retry before testing the current revision**. Otherwise an edit would conflict with its own successful first attempt. Recording an edit ID and checking a revision in separate uncoordinated transactions is insufficient.

### 5.1 Retry and retention

Persist the original typed submission or an unambiguous representation of its meaning. Preserve unknown fields or reject a schema the provider cannot safely compare. Transport headers, current routes and concrete replica endpoints are excluded. The profile must pin comparison semantics across upgrades.

The resource profile MUST publish a guaranteed minimum outcome retention interval and a safe retry policy accounting for delivery delay. A client records its first possible transmission time durably and uses a conservative deadline. Time spent offline before first transmission consumes no retry window. If elapsed time, continuity or delivery bounds are uncertain, stop automatic replay and reconcile.

A provider MUST guard against a late copy executing a previously decided request as fresh work. For a state-changing success the advanced revision fences the original precondition. A retained decision or equivalent rejection fence is required while an old submission could still execute with the same precondition, including a rejected batch or a no-op whose reply has expired. If full replies are compacted but a fence remains, return ReconciliationRequired. Profiles must specify how fences expire safely or bound admission. A bounded cache alone cannot guarantee indefinite deduplication.

### 5.2 Interpreting outcomes

| Outcome | Meaning and client action |
|---|---|
| Ok(receipt) | Persist replies and commit boundary. Reconcile observation separately |
| Conflict(current) | The admitted submission did not commit. Refresh the authorized base before rebasing |
| HistoryChanged | Verify continuity and refresh. Never transplant pending edits into a new history automatically |
| InvalidCommand or IdentityCollision | Repair the indicated command and affected dependencies |
| LimitExceeded | Rework the submission without silently sacrificing atomicity |
| AccessDenied | Stop retries and enforce local access policy. Revocation can prevent disclosure of a previous success |
| EditIdMismatch | Stop. Investigate reuse or journal corruption |
| ReconciliationRequired | Retained evidence cannot supply a definitive receipt. Use application-specific recovery |
| Timeout, malformed response or lost connection | Preserve the immutable submission. Its outcome may be unknown |

An error from a different authority or an expired retry context cannot establish the fate of a previous uncertain submission. Reconciliation may use an authorized audit record, retained creation provenance or a resource-specific lookup. Matching visible state alone may be coincidental. If evidence is insufficient, expose the uncertainty to the user.

## 6. Working with GPE-008

A profile supporting both interfaces MUST declare whether its observation revision is a valid edit precondition. The initial paired profile uses one verified identity, scope, epoch and revision sequence for both. Every relevant committed transition must advance that sequence. Hidden dependencies are always revalidated at the authority.

A filtered observer cannot substitute an unrelated projection counter for the application revision. If a safe shared scope is unavailable, obtain a separate authorized edit base through a resource-specific operation. The generic paired algorithm below then requires a profile-specific mapping. Backend positions, registry revisions and observation numbers are never interchangeable by default.

### 6.1 Local journal and working state

A generic library can manage three layers.

| Layer | Contents |
|---|---|
| Confirmed view | Last verified snapshot or replay prefix and its atomically committed cursor |
| Intent journal | Durable ordered commands, object IDs, dependencies, original base, attempt records and receipts |
| Working view | Confirmed state plus locally evaluated intents whose effects are still pending |

The application supplies deterministic local preview, authoritative change application and domain-specific reconciliation. Local success is provisional. Preserve the base state or sufficient preimages for a later three-way comparison. Store pending edits under the intended logical resource and actor. GPE-004 rebinding must never redirect an existing journal to a different resource.

Before sending, durably freeze the EditId, expected revision, exact commands and attempt status. A crash between marking an attempt and transmitting it must be handled as possible transmission. One in-flight batch per resource and actor is the recommended initial client policy. Users may keep editing while it is outstanding. Later intents remain drafts until their dependencies and base are confirmed.

### 6.2 Receipt and observation races

An EditReceipt proves a decision. A GPE-008 cursor proves which state has been materialized. Advancing the cursor from a receipt alone would skip changes.

| Arrival order | Required handling |
|---|---|
| Receipt first | Persist the typed replies. Keep a pending presentation until confirmed state covers the receipt revision. Do not submit the edit again |
| Observation first | Advance confirmed state normally. If attribution is uncertain, isolate the speculative overlay or freeze its presentation pending a decision |
| Receipt lost | Recover using the original EditId within the retry contract. An optional authorized edit marker may identify inclusion but cannot reconstruct missing typed replies |
| Snapshot overtakes the receipt | In the same continuous paired history, a confirmed snapshot at or beyond the successful receipt includes its transition, even if later edits changed the object again |
| Successful no-op | The existing confirmed cursor may already cover the receipt. Do not wait for a nonexistent change |

Once coverage and success are both verified, retire the speculative effect and rebuild the working view from the confirmed state and remaining intents. Persist the transition or make it reconstructible after a crash. Never blindly overlay an uncertain increment on a view that may already include it. An implementation without provenance may show the confirmed view and a separate pending indicator.

### 6.3 Conflict recovery

On reconnection, first resolve uncertain submissions under their original identities. Refresh the confirmed view using Versioned.Read, accepting snapshot fallback. Compare pending intents with the original base and the refreshed state. Drop obsolete drafts, rebase safe edits, and surface incompatible changes. Block dependent drafts behind unresolved conflicts. Preserve the atomic intent of a rejected batch. A revised batch receives a fresh EditId, even when only the expected revision changes.

The resource author defines semantic safety. Renaming a file by stable ID survives a parent-directory move only if the intended operation still makes sense. Concurrent renames can require user choice. An extension may offer other concurrency policies through a distinct operation. Strict Apply always retains its published guarantee.

## 7. Worked example · an offline photo album

~~~text
module example.photos

struct AlbumId { @1 id: UUID }
struct PhotoId { @1 id: UUID }

variant AlbumCommand {
    @1 Create { @1 album: AlbumId  @2 title: String }
    @2 Add { @1 album: AlbumId  @2 photo: PhotoId }
    @3 Rename { @1 album: AlbumId  @2 title: String }
}

variant AlbumReply {
    @1 Created { @1 album: AlbumId  @2 canonicalTitle: String }
    @2 Added { @1 inserted: bool }
    @3 Renamed { @1 canonicalTitle: String }
}
~~~

The collection implements Editable[AlbumCommand, AlbumReply] and a compatible Versioned view. The example uses short labels for UUIDs. Photo P already belongs to the collection.

| Step | Event | Durable result |
|---|---|---|
| 1 | At E:42 the phone goes offline and allocates album A | Drafts Create(A, " Trips "), Add(A, P) and Rename(A, "Summer") reference the same A |
| 2 | Another device edits an unrelated album | Authority advances to E:43 |
| 3 | Phone submits batch K against E:42 | Conflict(E:43). None of the three commands ran |
| 4 | Phone catches up and verifies A is unused and P remains available | Rebased submission L uses E:43 and preserves A |
| 5 | Authority commits all three commands | One transition to E:44. Replies are Created(A, "Trips"), Added(true), Renamed("Summer") |
| 6 | Phone receives the E:44 change but loses the RPC reply | Confirmed album is Summer. L remains unresolved and its overlay is isolated |
| 7 | Phone retries L through an eligible replica within retention | Original typed replies and E:44 are recovered. No second album or revision 45 |
| 8 | Phone persists the receipt and verifies coverage | Rebuild working state without L |

The first reply contains the title immediately after creation. The final state contains the later rename. The album ID is stable throughout. A Firefly resource address for a hosted album, if any, remains allocated by its owning Glow node.

## 8. Replication, authorization and external effects

Under GPE-007 the logical target is the verified replica group. The ordered commit path must include expected-revision checks, actor authorization, deduplication, deterministic reply data and the observable transition. Checkpoints must preserve retry evidence and outstanding fences. A follower that cannot establish an authoritative decision must refuse or defer the edit. Switching endpoints never changes the logical EditId. A history discontinuity requires reconciliation.

Authorization to observe does not grant authorization to edit. Recheck disclosure of old receipts, including server-assigned IDs and private data. A stale offline permission cannot authorize a commit. On revocation quarantine or discard affected drafts and cached data under the application’s GPE-006 policy. Never retry under another actor automatically.

The atomicity guarantee covers the authoritative transactional state. A provider integrating an external action must define its durable dispatch and outcome semantics separately. Neither command retries nor observation replay confer exactly-once execution on external devices.

## 9. Conformance and open integration work

| Test | Required observation |
|---|---|
| Two competing state-changing submissions at one revision | At most one succeeds at that base |
| Invalid final command after valid earlier commands | No partial state, success replies or revision advance |
| Duplicate request arrives concurrently or after restart | One decision, identical typed replies within authorized retention |
| Same ID with different commands, actor context or expected revision | Reject conflicting reuse within scope. Never disclose another actor’s receipt |
| Offline creation followed by dependent commands | One stable object ID, replies ordered by command |
| Identity collision in a creation batch | No overwrite or accidental dependency retargeting |
| Receipt before observation, observation before receipt, lost reply | Same final state with no double application |
| No-op with Unit replies | Correct logical reply count and no wait for a new revision |
| Expired outcome, changed epoch or revoked actor | No unsafe automatic resubmission |
| Failover after checkpoint or snapshot compaction | Retry evidence and revision coverage remain distinct |
| Oversized reply or batch | Preserve atomicity and report the limit before committing where determinable |

Start with the album model, durable journal crash injection and both GPE-008 delivery orders. Then run the same cases across a GPE-007 checkpoint and replica replacement. Before interoperability testing publish declaration IDs, profile-specific reply mappings, failure codes, retention and fence policies, and encoding limits. This proposal adds no packet kind, node service or change to the GPE-008 interface.
