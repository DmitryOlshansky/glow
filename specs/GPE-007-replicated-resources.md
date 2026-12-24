# GPE-007: Replicated Resources

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft 0.1 for review |
| Category | Resource model and library contract |
| Foundation | Glow Architecture Specification, GPE-001 Typed Streams |
| Related | GPE-004 Dynamic Resource Binding, GPE-005 Personal Computing Environments, GPE-006 Identity, Domains and Authorization |

## 1. Decision

Glow applications may implement one logical resource through several independently addressed replicas. A reusable library helps resource authors coordinate those replicas, maintain durable histories, recover state and select eligible endpoints. Each application explicitly integrates the library and defines what its operations mean under replication.

**An existing Firefly resource remains an ordinary resource until its implementation participates in a replication protocol.** GPE-007 introduces no generic wrapper, automatic interception of RPC calls, replication annotations, new Firefly reference type, shared IPv6 address or mandatory node service.

The first useful implementation should let a developer write a Domain provider once, deploy the same program on three authorized nodes and exercise it through ordinary Domain operations. It should also let an Environment provider reuse the same synchronization and recovery code with its own state and operations.

MUST, SHOULD and MAY express conformance requirements in this draft. Examples use library pseudocode. No wire encoding or consensus algorithm is standardized here.

## 2. Scope and assumptions

The base contract covers logical identity, explicit participation, endpoint discovery, consistency guarantees, durable recovery and failover. This draft specifies two optional implementation profiles for resources with one ordered history. An implementation declares which profile it supports. It need not implement both.

The assumed failure model includes crashes, restarts, disconnection, partitions, duplicate requests and delayed messages. Admitted replicas are trusted to implement the protocol correctly. A malicious voting member, arbitrary corruption of all durable copies and compromise of a host holding plaintext are outside these guarantees.

Deferred work includes general multi-writer merging, automatic placement and balancing, virtual addresses, transparent process migration, generic wrappers and transactions across resources. A specialized resource may use its own replication algorithm if it states and satisfies the contracts it advertises.

## 3. Meaning of a replicated resource

| Term | Meaning |
|---|---|
| Logical resource | The resource a consumer intends to use, with one public interface contract and identity |
| Group ID | Persistent identifier of this logical resource within a trusted authority namespace |
| Replica | An admitted participant maintaining resource state |
| Replica ID | Stable identity of a participant within the group, independent of its current address |
| Endpoint | An ordinary Glow resource with a node-owned IPv6 address that can serve or forward eligible requests |
| Seed | A discovery hint used to locate candidate endpoints |
| Membership configuration | The authoritative set of participants, roles and configuration version |
| History epoch | Identity of a continuous authoritative history, changed on discontinuous recovery |
| Position | A point in that history under the selected profile |

The base model assigns one group to one logical resource. Several resources MAY share a library process, storage engine or consensus backend while preserving distinct logical identities and authorization boundaries.

~~~text
Photo workspace ── saved target ──► FamilyDomain (group D)
                                        │
                       ┌────────────────┼────────────────┐
                       ▼                ▼                ▼
                   Replica A        Replica B        Replica C
                   Home server      Desktop          Router
                   endpoint A       endpoint B       endpoint C
~~~

Each endpoint has its own registry record. Its owning node alone allocates its address and publishes its metadata, revision and deletion. Packet delivery and lifecycle dependencies follow existing Glow rules. Losing a route, deleting an endpoint or restarting a provider does not by itself delete the group or change its voting membership.

### 3.1 Identity across changes

| Event | Group ID | History epoch | Other change |
|---|---|---|---|
| Reconnect or select another replica | Retain | Retain | Session or endpoint |
| Ordinary replica restart | Retain | Retain | Revalidate local state and membership |
| Leader change | Retain | Retain | Backend leadership term or equivalent |
| Admit or retire a replica | Retain | Retain | Membership configuration |
| Restore an older backup after loss of authoritative history | Retain only through explicit authorized recovery | Replace | Reconcile lost changes before authoritative service |
| Create an independent copy from a snapshot | Allocate new | Allocate new | Establish a separate authority |
| Choose another logical resource | Different target | Target's own epoch | GPE-004 rebinding |

A group ID MUST never be silently reassigned to an unrelated resource. An epoch change invalidates old cursors and assumptions about continuity. A leadership term, a membership version, a storage position, an application revision and a node registry revision serve separate purposes. Implementations MUST NOT assume their numeric values coincide.

## 4. Responsibility boundaries

| Component | Owns |
|---|---|
| Glow node | Identity, links, registry, routing and supervision of local providers |
| Resource implementation | Public Firefly methods, command meaning, authorization, validation, application state, schema and external effects |
| Replication library | Group metadata, coordination with the selected backend, recovery, catch-up, snapshot transfer, progress and endpoint eligibility |
| Storage adapter | Durable records, metadata, atomic installation and crash recovery required by the chosen backend |
| Client library | Resolve an explicitly chosen group, preserve request identity and select a compatible endpoint |
| Deployment tool or operator | Choose authorized hosts, provision storage and start or retire processes |

Implementations may combine these responsibilities in one process. Consumers call the resource's normal methods. The library MUST NOT infer from a method name whether a call is a read, a repeatable mutation or an external effect.

## 5. Locating and verifying replicas

A client that opts into group resolution retains an application-level descriptor. A deployment can store it privately, pass it in bootstrap configuration or expose it through an authorized application-specific interface.

~~~text
GroupLocator {
    authority
    group_id
    expected_interface
    compatible_versions
    seeds: List[ResourceRef]
}
~~~

This is library data. In the base implementation a direct Firefly reference continues to point to one concrete endpoint. A caller with only that reference has no implicit failover. A group-aware client resolves the locator and uses an ordinary Firefly client for the selected endpoint.

1. Begin with a trusted association between the intended group and its authority. Seeds and registry tags locate candidates.
2. Verify the candidate's identity and its association with the intended group using the authority's supported membership mechanism. Check interface compatibility and permitted role.
3. Choose an eligible endpoint for the requested operation. Health, latency and locality MAY rank eligible endpoints.
4. The serving provider MUST establish the requested consistency and authorization when handling the call. A prior status report cannot prove current eligibility.
5. On rejection or endpoint loss, refresh candidates within a bounded retry budget. Report unavailability if no eligible endpoint can be verified.

Enrollment requires explicit administrative authority. Advertising the same group ID or DNS tag cannot admit a replica. A removed participant may still hold data and stale discovery metadata. Its former authority MUST NOT suffice to serve current decisions. Replication traffic and snapshot access require separate authorization from ordinary resource reads.

An application using GPE-004 MAY store the locator alongside its desired binding and keep an effective endpoint locally. An endpoint switch within the same verified group preserves binding intent. A direct binding cannot be silently upgraded to a group binding. GPE-005 bookmarks must preserve whether the user selected an endpoint or the logical resource.

## 6. Consistency profiles

The resource author documents the required guarantee for each public operation and supplies the corresponding library call. A consumer must be able to distinguish the guarantees through a versioned resource contract. An implementation MUST refuse unsupported guarantees. Stronger results are permitted.

| Property | Single writer with followers | Consensus-backed ordered history |
|---|---|---|
| Mutation authority | One designated writer | Backend's authorized commit path |
| Successful mutation | Durably committed at the writer under the advertised durability contract | Durably committed by the backend under its active membership rules |
| Current read | Writer with valid exclusive authority, serialized with commits | Backend-confirmed read barrier followed by local application through that position, or equivalent |
| Writer or quorum unreachable | Stop new commits until authority is restored | Only a partition able to establish the required authority may commit |
| Follower reads | Explicit snapshot or bounded reads where permitted | Same, or current reads with backend confirmation |
| Automatic promotion | Outside the base profile | Subject to backend election and fencing rules |

The single-writer profile is useful for developing log shipping and recovery. Asynchronous followers may lack acknowledged writes after permanent writer loss. A lagging follower MUST NOT promote itself on timeout. Moving write authority requires an explicit procedure that excludes the old writer and accounts for acknowledged history.

The consensus profile SHOULD use an established implementation with its own persistent protocol state and safe membership changes. Each resource author selects a backend appropriate to the deployment. Three voting participants with a stable majority configuration require two for quorum. A connected pair may make progress if the backend's election, storage and timing conditions hold.

### 6.1 Reads

- **Current** means a read observes all mutations that completed before the read began and fits one real-time-consistent ordering with concurrent operations. A local leader flag or the greatest locally observed revision is insufficient.
- **At least a position** requires the same history epoch and an applied position at or beyond the supplied minimum. This supports reading one's own completed write. Concurrent later writes can still be absent.
- **Bounded** requires reliable evidence that the contract's freshness limit is satisfied. Time since a local copy was received does not establish source freshness. Expired or unverifiable evidence requires refresh or refusal.
- **Snapshot** returns a coherent historical view with its epoch and position. It makes no claim to currentness.

The last three modes are optional. A provider MUST NOT silently weaken Current to any of them. A fresh copy of the data does not by itself authorize a caller to read it. Applying GPE-006 may require a separate current authorization decision even when content is historical.

## 7. Explicit integration by a resource author

A provider integrates the library inside its normal Firefly handlers. A suggested library surface follows. All calls are local to the integrating application.

~~~text
openReplica(group, localReplica, storage, backend, callbacks) -> replica
replica.submit(operationKey, command) -> result | unknown | rejected
replica.read(guarantee, query) -> value, position | unavailable
replica.status() -> localProgress
replica.checkpoint() -> snapshotInfo
resolve(groupLocator, requestedGuarantee) -> candidateEndpoint
~~~

The application supplies deterministic command interpretation, query logic, state serialization, restore validation and schema compatibility. It explicitly decides which methods use these facilities. State transitions may be implemented with transactional storage or an in-memory model reconstructed from durable state. The logical contract is identical.

### 7.1 Domain example

~~~text
Domain.RemoveMember(request, caller):
    actor = authenticate(caller)
    key = (domain.group, actor, request.operation_id)
    command = RemoveMember(actor, request.expected_version, request.member)
    return replica.submit(key, command)

Domain.ListMembers(caller):
    actor = authenticate(caller)
    return replica.read(Current, state => visibleMembers(state, actor))
~~~

In the ordered transition for RemoveMember, the application checks prior execution of the operation, authorization against the committed domain state, the expected application version and membership rules. A successful transition invalidates dependencies on that membership incarnation and advances the domain revision. The application stores the result and retry metadata consistently with the transition. A rejection may occupy a log position without incrementing the domain revision.

Authentication and obviously invalid input may be checked before submission. A mutable authorization decision made before ordering MUST NOT bypass the check at the serialization point. Replicas use the same validated inputs. They MUST NOT consult independent clocks, random generators or changing external services to decide a replayed transition. Values affecting the outcome must be captured in the ordered input or derived from committed state. External authority evidence requires a resource-specific validation protocol.

The client receives a successful mutation result only after commitment and the application result are established. A backend may expose a pending receipt earlier if the distinction is explicit.

### 7.2 Environment example

An Environment provider can reuse the same library to order GPE-005 Apply batches. It checks the expected environment version once against the ordered state and applies the entire batch or rejects it. A switch of provider endpoint MUST NOT change workspace IDs, replay a launch or restore a stale preference over a newer edit.

GPE-005 Watch emits authorized application events from committed state. Its cursor can differ from the storage position. A replacement provider either resumes at a verified boundary or supplies a fresh snapshot. The library never exports an unfiltered administrative log as an application watch.

## 8. Logs, snapshots and recovery

Each replica needs persistent local storage appropriate to its role. A Glow Log[T] is a candidate for an ordered committed change history. A backend may require stronger facilities for durable votes, terms, uncommitted suffix replacement, write ordering and atomic metadata updates. An adapter MUST establish those guarantees before using a Log as backend storage. A separate committed export log is optional.

A replica MUST distinguish locally stored, committed and applied progress. Only committed changes become visible as authoritative state. An interrupted apply must recover without repeating logical effects. Implementations may commit application state, applied position and retry results together or reconstruct all three deterministically from the same verified checkpoint and committed history.

A checkpoint identifies the group, history epoch, included position, application schema, application revision and required retry records. It MUST include or be consistently associated with the backend's required configuration and recovery metadata. Snapshot transfer MAY use an authorized GPE-001 stream with bounded buffering.

### 8.1 Joining or restoring a participant

1. Provision an authorized participant and verify group identity, implementation compatibility, role and storage.
2. Select a consistent committed snapshot at position P. Preserve a means of obtaining the following committed changes while transfer proceeds.
3. Stage the snapshot separately. Verify its provenance, integrity, schema, group, epoch and boundary before installing it atomically.
4. Apply the contiguous committed suffix after P. If history has been compacted past the required boundary, restart from a newer compatible checkpoint.
5. Confirm progress and role with the backend before enabling eligible operations. Admission as a voting member is a separate authorized transition.

A failed transfer leaves the prior valid state recoverable. A restarted replica MUST check current membership before resuming authority. Compaction MUST retain sufficient state for recovery and advertised retry guarantees. Snapshot installation MUST NOT overwrite a newer valid committed history with an older one.

Schema upgrades require an agreed compatible command reader and deterministic behavior across participating implementations. A node unable to interpret an entry MUST stop applying at that boundary, report incompatibility and decline operations requiring newer state. It MUST NOT skip the entry.

## 9. Retries, streams and external effects

The caller generates a stable operation ID before submitting a mutation. Retry identity includes group, authenticated actor, operation ID and a comparison of the original request's meaning, including arguments and expected version. The concrete endpoint is excluded. On an uncertain response a client preserves the original operation ID and actor context.

The replicated state MUST retain enough information to deduplicate within a declared retry window. A matching retry returns the prior outcome only to a currently authorized recipient. Conflicting reuse is rejected. A known retry is recognized before checking an expected version that the first successful attempt may have advanced. Once retention expires or the history epoch changes, an uncertain request requires reconciliation before resubmission. A timeout is never proof of failure.

A lost stream connection follows GPE-001 failure semantics. A group-aware client may reconnect and open a fresh stream. Continuation requires a profile-defined cursor and replay boundary. Firefly stream handles, device leases, input focus, process memory and open operating-system handles are not recreated by replaying resource state.

Replicas MUST NOT independently execute physical or externally visible actions when replaying a command. A resource with external effects SHOULD commit an intent, assign an eligible executor, record completion and use provider-supported deduplication or fencing. If a printer cannot establish whether a job already ran, the correct status may be unknown. Replication alone cannot guarantee exactly-once printing.

## 10. Membership, placement and operations

Deployment answers which programs should run and on which nodes. Replication membership answers which participants may receive state, vote or serve operations. Starting a process does not grant membership. Removing a process definition does not safely remove a voter.

In the base deployment an operator chooses hosts and provisions each provider through existing authorized supervision. The provider persists local replica identity and backend state. A supervisor may restart it. Group bootstrap MUST be explicit and must not run again on a routine restart or when peers are unreachable. A partitioned participant MUST NOT create a replacement group under the same identity.

Where supported, a participant joins initially as a non-voting learner. Promotion, removal and replacement MUST follow the backend's safe configuration-change protocol. Replica admission is a highly privileged operation because even a read-only replica may receive complete private state. A client with a filtered cache is not automatically a replica.

The library SHOULD expose authorized local status including group, replica, role, configuration version, history epoch, committed and applied progress, catch-up status and last failure. It SHOULD distinguish endpoint reachability from eligibility. A management UI should explain when choosing another endpoint cannot restore quorum.

An optional deployment service can coordinate provisioning later. Its continuous availability is unnecessary for normal operation of an established group whose other dependencies remain satisfied.

## 11. Household Domain failure trace

Assume three voting replicas A, B and C on separate nodes, a stable majority configuration and Domain revision 41 in epoch E. The numbers below are application revisions.

| Step | Event | Required result |
|---|---|---|
| 1 | C becomes isolated from A and B but remains reachable by the TV | C cannot prove a Current decision through the majority and must decline or forward it |
| 2 | Alice submits removal of Bob through A with operation K and expected revision 41 | A and B commit the authorized change. Domain revision advances to 42 |
| 3 | The reply to Alice is lost | Her client reports uncertain completion and retains K |
| 4 | Alice retries through B while the majority remains available | B resolves K to its original outcome if disclosure is authorized. No second removal or revision 43 |
| 5 | The TV asks C for current membership | C cannot return revision 41 as current. Previously permitted bounded evidence retains only its original lifetime |
| 6 | C reconnects and catches up | It applies the removal. Current service requires a fresh eligibility check |
| 7 | Only one voter remains reachable | No new majority-backed administrative change can commit. Authorized historical inspection may remain possible |

This trace separates three events that a user interface should distinguish. The group committed a change, the caller learned the result, and a disconnected TV enforced it. GPE-006 governs the final enforcement deadline. The group cannot recall data already delivered.

## 12. Conformance and implementation sequence

The following are acceptance criteria for a future implementation. They have not been executed against a Glow runtime.

| Test | Expected observation |
|---|---|
| Two nodes advertise identical tags with different group identities | Resolution rejects substitution |
| A removed endpoint remains visible in a stale registry | It cannot establish current authority |
| Two administrative changes use the same expected revision | At most one incompatible mutation succeeds |
| An acknowledged commit precedes a Current read through another endpoint | The read includes it or fails explicitly |
| A minority replica can answer network probes | Current operations still fail without the required authority |
| A retry crosses endpoints and a checkpoint | The original outcome survives within the retry contract |
| A timed-out operation ID is reused with changed arguments | Conflicting reuse is rejected within retention |
| A snapshot transfer is interrupted | No partial state becomes authoritative |
| A joining replica falls behind compaction | It restarts from a sufficient snapshot without skipping changes |
| An older binary encounters an unsupported command | It stops at the incompatible boundary |
| A supervisor restarts a voter in isolation | It does not bootstrap a new group or assume leadership |
| A client loses a Watch stream | It resumes from a verified cursor or receives a coherent fresh snapshot |
| A restored backup lacks known revocations | Current authorization remains disabled pending explicit recovery |
| A replica replays an external action intent | Replay does not itself execute the action |

### Implementation sequence

1. Build a single-writer test resource with two local histories, checkpoint installation and interrupted catch-up. Validate recovery with a simple key-value model.
2. Add explicit group resolution, ordinary Glow endpoints and typed transfer streams. Demonstrate that changing endpoints preserves logical binding identity.
3. Integrate an established consensus backend. Test quorum loss, applied read barriers, retries, safe member replacement and recovery before using the implementation for live authorization.
4. Implement the household Domain trace and a second independent Environment provider. Use the differences between them to refine the library surface.

This work does not change Glow Phase 1 or make the node registry depend on the replication library.

## 13. Review decisions

This draft proposes library-level group locators, one logical resource per group, two ordered-history profiles and manual placement as an initial baseline. Open decisions include group identity representation, membership evidence, concrete backend and storage adapter, versioned transfer formats, retry retention and application upgrade procedures.

A future extension can consider virtual IPv6 routing, generic wrappers or multi-writer reconciliation after independent implementations establish which semantics transfer across resource types. None is required for GPE-007 conformance.
