# GPE-013 — Processes and Supervision

| | |
|---|---|
| Status | Draft 0.1 for review |
| Date | 21 December 2026 |
| Scope | Node services, application lifecycle and local execution |
| Depends on | GPE-004, GPE-006, GPE-008, GPE-009, GPE-009.1, GPE-012 and GPE-012.1 |
| Integrates with | GPE-005 and GPE-012.2 |

## 1. Architectural contract

A phone asks a home server to compile a project. The server creates a process, runs the compiler and retains its outcome. The phone disconnects. Later the user opens the same process from a laptop to inspect the result. Losing the phone connection and reconnecting from a different device cause no lifecycle transitions.

This proposal makes three guarantees.

1. **Every Glow node provides exactly one intrinsic ProcessSupervisor.** It exists for the lifetime of the node identity. Applications cannot create, replace, stop or delete it.
2. **A Process is a single persistent resource.** Its configuration, lifecycle requests and observed state share one identity. A stopped process remains addressable. ProcessConfig is a copyable value with no independent resource identity.
3. **Execution stays on the owning node.** The launcher chooses that node by choosing its supervisor. Every execution of the process runs inside the node's authorized local execution boundary. Application bindings may cross nodes.

MUST, SHOULD and MAY express requirements, recommendations and permissions. Firefly nominal declaration and method IDs remain for tooling to assign and publish. Declarations below extend module glow.process unless qualified otherwise.

## 2. Identity, discovery and placement

The node advertises its intrinsic supervisor under the well-known service role glow.process.supervisor in its authenticated registry. Resolve the advertised resource by node identity, role and interface. An ordinary application registration cannot claim this role. Conflicting authoritative advertisements invalidate discovery until reconciled. The logical service survives node restart. A changed endpoint requires fresh authenticated resolution.

A process is identified by the owning node's persistent public key and a caller-generated ProcessId. The node records the authenticated controlling principal separately. Neither the creating device nor an application-supplied principal field determines authority. The supervisor persists the mapping to the process resource and restores it on restart. A retired ID cannot be reused under that node identity.

A launcher MAY rank nodes using runtime availability, proximity to data, power, screen latency and policy. Explicit placement selects one supervisor. Preferred or automatic selection may choose among authorized supervisors before submission. After an uncertain creation result the launcher MUST reconcile with the chosen node before launching the same job elsewhere. Identical UUIDs on different nodes do not suppress duplicate work.

The chosen supervisor applies GPE-012.1 locally. An explicit remote runtime target is invalid. Under Preferred, remote targets are ineligible and the saved fallback rules still apply. A local proxy that forwards guest execution elsewhere is ineligible. A node without a suitable runtime can still manage stopped or pending processes.

## 3. Persistent configuration

~~~firefly
module glow.process

struct ProcessId { @1 id: UUID }

struct InstallationUse {
    @1 catalogAuthority: Array[u8, 32]
    @2 catalog: glow.installation.CatalogId
    @3 installation: glow.installation.InstallationId
    @4 profileAuthority: Array[u8, 32]
    @5 profile: glow.installation.ProfileId
}

enum DesiredState {
    Stopped = 0
    Running = 1
    Suspended = 2
}

enum RestartPolicy {
    Never = 0
    OnFailure = 1
    Always = 2
}

struct ProcessConfig {
    @1 name: String
    @2 intent: glow.execution.ExecutionIntent
    @3 installation: Optional[InstallationUse]
    @4 desired: DesiredState
    @5 restart: RestartPolicy
}
~~~

ExecutionIntent contains the exact ProgramRef and RuntimeBinding. A catalog launch resolves the release before creation. A later catalog update cannot rewrite the pinned intent. An authorized change to another release requires an explicit edit and renewed trust, compatibility and admission checks. A supervisor SHOULD retain the verified package while it is needed and MUST report unavailable content if it cannot recover it.

InstallationUse records the qualified installation and its default profile for the authorized subject. This draft uses persistent 32-byte authority keys. A stateless installed program may carry the association without receiving any profile handles. Direct package launches omit the association and require independent authorization. A host MUST NOT convert an installed launch into a direct launch to bypass removal or loss of access.

The supervisor records the GPE-006 subject and permitted delegation under authenticated authority. Recheck the installation association, pinned release policy, profile compatibility and current grants at each admission. Removal prevents new admissions through the installation. Already admitted executions follow applicable revocation policy. Replacing the installation or subject requires a new process in this draft.

### 3.1 Application bindings

Each process owns one GPE-004 Bindings resource for its lifetime. Its durable selections form part of the process definition. They use GPE-004's own concurrency and notification protocol. ProcessConfig does not duplicate that mutable map. To configure a process before it can run, create it Stopped, populate its slots, then request Running. A copied ProcessConfig alone copies no binding choices, execution history or grants.

Derive startup slots from the selected GPE-012 program and image. Combine authorized process selections, profile preferences and permitted interactive choices under GPE-004. Enforce host and supervisor constraints throughout. The runtime binding lives exclusively in ExecutionIntent. Guest binding edits cannot redirect execution.

The supervisor maintains a monotonic binding generation for changes to durable desired selections, including dynamic definitions. A successful mutation must be reflected before a subsequent admission relying on those selections. Effective availability changes alone do not increment it. Hot changes may take effect without restarting. Report unsatisfied startup-only changes until the next admission. Never persist live handles, open streams or an ambient credential set as configuration.

## 4. Observation

~~~firefly
enum ProcessStatus {
    Stopped = 0
    Pending = 1
    Starting = 2
    Running = 3
    Suspending = 4
    Suspended = 5
    Stopping = 6
    Completed = 7
    Failed = 8
    Unknown = 9
    Deleting = 10
}

struct ExecutionInfo {
    @1 id: glow.execution.ExecutionId
    @2 runtime: glow.execution.RuntimeTarget
    @3 candidate: glow.execution.Candidate
    @4 generation: u64
    @5 bindings: u64
    @6 run: u64
}

struct Outcome {
    @1 id: glow.execution.ExecutionId
    @2 failed: bool
    @3 exitCode: Optional[i32]
    @4 reason: String
}

struct ProcessState {
    @1 id: ProcessId
    @2 config: ProcessConfig
    @3 generation: u64
    @4 bindingGeneration: u64
    @5 run: u64
    @6 status: ProcessStatus
    @7 current: Optional[ExecutionInfo]
    @8 last: Optional[Outcome]
    @9 deleting: bool
    @10 reason: String
}
~~~

ProcessState is both the single snapshot value and the complete replacement change for a process. It contains no live references. A process has one GPE-008 revision sequence per authorized view. The supervisor directory has its own sequence. A change to either is atomic within that view. No common revision across resources is implied.

| Counter | Meaning |
|---|---|
| generation | Starts at one. Advances on each accepted process command and on entry to deletion |
| bindingGeneration | Starts at zero. Identifies the current durable application binding choices |
| run | Starts at zero for Stopped or one for Running. Advances on a fresh user request to run or restart |
| current.generation and current.bindings | Frozen inputs at execution admission |
| current.run | User request served by this incarnation, shared by its automatic retries |

Counters MUST NOT wrap. Current may identify an unresolved attempt. It does not certify that code is running. An older frozen generation can reflect a harmless rename. Compare actual launch inputs to determine whether a replacement is necessary. A hot binding change is observable through Bindings even though the frozen admission record stays unchanged.

Last is the most recently confirmed terminal execution outcome. The supervisor persists it and the retry decision across reboot. Live runtime phase, connectivity and readiness require fresh evidence. Reason strings are bounded diagnostics for humans. Consumers use status and typed fields for decisions. Exclude secrets, command contents and private paths from diagnostics.

## 5. Firefly interfaces and mutations

~~~firefly
struct CreateProcess {
    @1 id: ProcessId
    @2 config: ProcessConfig
}

struct DeleteProcess {
    @1 id: ProcessId
    @2 expected: u64
}

variant DirectoryCommand {
    @1 Create(CreateProcess)
    @2 Delete(DeleteProcess)
}

variant DirectoryReply {
    @1 Created(ProcessId)
    @2 DeletionAccepted(ProcessId)
}

struct ProcessInfo {
    @1 id: ProcessId
    @2 name: String
    @3 generation: u64
    @4 status: ProcessStatus
}

variant DirectoryChange {
    @1 Present(ProcessInfo)
    @2 Removed(ProcessId)
}

enum LookupError {
    Missing = 0
    Denied = 1
    Unavailable = 2
}

resource ProcessSupervisor :
    glow.observation.Versioned[List[ProcessInfo], DirectoryChange],
    glow.editing.ConcurrentEditable[DirectoryCommand, DirectoryReply] {
    Open(@1 id: ProcessId) -> Result[Process, LookupError]
}

variant Action {
    @1 SetDesired(DesiredState)
    @2 Restart
    @3 Rename(String)
    @4 SetIntent(glow.execution.ExecutionIntent)
    @5 SetRestartPolicy(RestartPolicy)
}

struct ProcessCommand {
    @1 expected: u64
    @2 action: Action
}

struct ProcessReply {
    @1 generation: u64
    @2 run: u64
}

resource Process :
    glow.observation.Versioned[ProcessState, ProcessState],
    glow.editing.ConcurrentEditable[ProcessCommand, ProcessReply] {
    Bindings() -> Bindings
}
~~~

Bindings denotes the existing GPE-004 resource type, imported by the interface publisher. The directory uses inherited edits for creation and deletion so both operations share GPE-009's durable retry semantics. Open returns the live process handle. Directory snapshots contain authorized entries in chunks. Present inserts or replaces a summary. Removed retires it. Reset the view epoch when access changes invalidate replay.

### 5.1 Edit contract

- Obtain the base from Version or a completed Read snapshot or change. Apply requires the exact revision. Commit may accept intervening observation changes under GPE-009.1 if the epoch, target generation and all action-specific dependencies still validate. Recheck state-dependent actions such as suspension against current execution evidence.
- This profile accepts exactly one command per submission. Reject oversized batches with LimitExceeded and empty batches under GPE-009. The directory checks unused identity for Create and expected process generation for Delete. Every process command checks expected against generation. Use Conflict for stale dependencies, IdentityCollision for reused creation IDs and AccessDenied for insufficient authority.
- InvalidCommand codes are 1 invalid configuration, 2 unsupported capability, 3 invalid transition, 4 nonlocal explicit runtime, 5 deletion pending and 6 counter exhausted. The sole command has index zero. Respect inherited history, identity and reconciliation errors.
- Create accepts Stopped or Running. Persist configuration, initial state, ownership, directory membership and receipt before acknowledging Created. Delete returns DeletionAccepted after persisting deletion intent. Process actions return the resulting generation and run. Commit each accepted request, replay evidence and resulting state transition atomically before initiating effects.
- Retain durable outcomes for at least 24 hours after decision, including across restart or removal. Preserve the receipt lookup path for retired targets through this interval, subject to authorization. Retry unchanged submissions with the same actor, target and EditId within the safe GPE-009 window. After uncertainty or expiry, reconcile first. Never turn a lost Restart receipt into a fresh unconditional restart.

Only controllers may change desired state. Require separate authority to create, inspect, reconfigure execution, manage grants or delete. A caller allowed to observe a process need not have access to its bindings. Restrict full-state reads to authorized viewers. Directory-only access may suffice for a task list. The runtime's raw Execution handle is supervisor-private.

## 6. Reconciliation

The supervisor serializes lifecycle decisions per process. Accepting an edit establishes durable intent. Observers follow Read to determine whether execution has caught up. Newer commands can supersede unfulfilled earlier requests.

| Request or event | Required behavior |
|---|---|
| SetDesired(Running) from Stopped, Completed or Failed | Begin a fresh run and reset automatic retry accounting |
| SetDesired(Running) while already running or pending with desired Running | Preserve the run and its retry budget |
| SetDesired(Stopped) | Cancel queued starts and retries. Stop any current execution and confirm termination |
| Restart | Request Running, advance run once and replace any prior incarnation after confirming its end |
| Rename | Update the process and directory without interrupting execution |
| SetIntent | Validate and stage the exact new inputs for the next start. Leave the admitted execution untouched |
| SetRestartPolicy | Apply to future exit decisions. Do not revive a finished run |
| Required startup resource absent | Remain Pending and observe availability |
| Delete | Reject further process edits, cancel launches, stop and retire after confirmed termination |

If a new Running request arrives during a committed stop, advance run and finish stopping before starting again. Repeated Stop requests are harmless. An automatic retry uses a fresh ExecutionId under the same run. A stopped or deleting process never retries. Loss of an attached screen or observation stream has no implicit lifecycle effect.

### 6.1 Completion and restart

Running requests one run subject to its restart policy. A terminal result can satisfy that request. Persist the terminal decision keyed by run so an idle reconciliation pass or reboot cannot accidentally repeat a completed job.

| Policy | Successful exit | Failed exit |
|---|---|---|
| Never | Completed | Failed |
| OnFailure | Completed | Retry within budget |
| Always | Retry within budget | Retry within budget |

An unrequested exit is successful when the runtime reports Exited with zero exit code or successful completion under its profile when no code exists. Failed, nonzero exit or a confirmed abnormal loss counts as failure. Ambiguous evidence yields Unknown. A requested stop or replacement bypasses this table. Persist failures and use bounded backoff against rapid exit loops. Publish the node's delay, window and limit to operators. Exhaustion yields Failed with a diagnostic. A normal one-shot job SHOULD use Never.

### 6.2 Optional suspension

Accept Suspended only from a confirmed running execution with a supported local pause and resume facility. Otherwise reject without changing intent. Report Suspending until confirmed. Resume the same incarnation and run when Running is requested from Suspended. If resumption races a pause, resolve the pause first. Stop and Delete also apply to paused executions.

GPE-012.1 provides no portable suspension primitive. Implementations without a suitable local facility may reject every suspension request. Confirmed loss of paused state yields Failed and requires an explicit fresh run. Never silently substitute a cold launch for resume.

## 7. Admission, execution and recovery

1. **Resolve.** Verify the pinned package, program, authorized subject and optional profile. Resolve required slots and evaluate eligible local runtime and image pairs under GPE-012.1. A definitive policy denial blocks admission. Transient missing prerequisites yield Pending.
2. **Freeze.** Recheck desired run, generation, binding selections, grants, current deletion flag and runtime evaluation. Allocate a fresh ExecutionId. Durably record the chosen provider, frozen request identity and attempt before Start can have effects. Reject stale plans.
3. **Start.** Pass the verified package view and authorized effective bindings using ExecutionRequest. Bootstrap the guest under its own principal. Only a certified pre-start rejection permits trying a different eligible pair under the saved policy. Record Starting until the provider confirms Running. Runtime Running reports execution progress. Application readiness requires separate application evidence.
4. **Observe.** Associate every callback with its execution ID. A late exit from a previous incarnation cannot terminate the current one. Persist a confirmed outcome and restart decision before clearing the attempt. Publish process and directory changes in recoverable order.
5. **Stop.** Request graceful Stop with a bounded timeout. Use Terminate only when authorized and safe for the provider's failure domain. A shared JVM may lack independent termination. Keep Stopping or Unknown until termination is confirmed. Never kill unrelated guests to complete a process deletion.

**At most one unresolved or live incarnation may exist per process.** After a timeout, lost Start reply or supervisor restart, reconcile the recorded attempt with the original provider. Use authenticated local runtime records or equivalent host evidence indexed by host and ExecutionId. Providers may use a private local recovery interface. A generic public runtime lookup operation is outside this draft.

A missing registry entry, expired transport retry cache or elapsed timeout proves neither termination nor absence of side effects. Keep Unknown when evidence is insufficient. Block new starts, fallback and final deletion until a reliable outcome is available. If there is proof that no incarnation can remain or subsequently start but a job's result was lost, record an indeterminate failure and require explicit retry for nonrepeatable work. This protocol cannot guarantee exactly-once external effects.

On node recovery, restore the supervisor directory, process configurations, bindings, run decisions, receipts and pending deletions. Reconcile all outstanding attempts before launching replacements. Preserve observation history or issue a fresh GPE-008 epoch. Restart of the supervisor never grants a new retry budget.

## 8. Provided resources and deletion

The node registers authorized resources published by an execution through its normal registry. Associate each publication with its process and incarnation for lifecycle cleanup. Address ownership, packet provider and lifecycle dependency remain distinct. A task manager may discover a process's Screens and services through that association.

Execution-scoped handles and streams expire with the incarnation. A provider may expose a stable process-scoped resource only if it preserves logical identity and can recover the promised state. Withdraw unavailable providers during recovery. Prevent a superseded incarnation from publishing under a replacement's identity. Stable process identity alone does not preserve a live stream.

Deletion sets deleting permanently. Use Deleting during ordinary cleanup and Unknown with deleting set when termination is uncertain. After confirming no outstanding execution, withdraw dependent publications, release process-held grants and retention claims, retire the process address and ID, then publish Removed. Recover interrupted cleanup idempotently. Keep independent installations, profiles, user documents and externally owned resources intact.

## 9. Worked trace

A user creates compiler process P on a home server with desired Stopped, generation 1 and run 0. They bind the source tree and output directory. The binding generation changes independently. A Running edit expecting generation 1 commits generation 2 and run 1.

The supervisor records attempt E1 before calling the local runtime. The phone disconnects. E1 finishes successfully under Never. The supervisor publishes Completed with last.id equal to E1. After reboot, the server restores that decision. No second compilation occurs.

From a laptop the user requests Restart expecting generation 2. The receipt contains generation 3 and run 2. A lost response and identical retry return the same receipt. Only one new run is admitted. If E2's Start reply is lost, the supervisor reconciles E2 before doing anything that might start another compiler.

## 10. Conformance scenarios

| Test | Required observation |
|---|---|
| Two clients discover the same node | One authenticated supervisor identity |
| Create Stopped and reboot | Same process, no execution |
| Explicit remote provider or disguised relay | Never execute through it |
| Change screen binding while running | Preserve execution when the binding supports live replacement |
| Status update races a rename | Commit may succeed at the unchanged generation |
| Two controllers edit the same generation | At most one command succeeds |
| Replay Restart after reboot within retention | Same receipt, no additional run |
| Lose Start response and request Delete | Deletion remains pending until attempt resolution |
| Successful Never job survives reboot | Completed, no automatic rerun |
| Running guest shares a JVM without safe termination | No forced shutdown of unrelated guests |
| Installation removed during execution | No new admission through the removed installation |
| Runtime cannot suspend | Typed rejection and unchanged desired state |

## 11. Deferred work

Cross-node process migration, transfer of process identity, automatic relocation, remote runtime delegation and portable execution snapshots are outside GPE-013. Creating a process on another node creates a different identity even when it uses the same package and profile.

Future interface work may standardize application readiness, diagnostic streams, portable suspension, runtime recovery lookup and a registry query for process publications. None requires additional supervisors or an independently addressable process definition.
