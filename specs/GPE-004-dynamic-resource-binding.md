# GPE-004: Dynamic Resource Binding

| Attribute | Value |
|---|---|
| Project | Glow |
| Proposal | GPE-004 |
| Status | Draft |
| Category | Application and Resource Model Extension |
| Date | 2026-12-19 |
| Dependencies | Glow Architecture Specification; GPE-001 (Firefly Typed Streams) |
| Related | GPE-002 (Distributed Screens); GPE-002.1 (DOM Screen Profile); GPE-003 (Distributed Devices) |

## 1. Abstract

This proposal establishes a model for dynamically selecting, acquiring, binding, replacing and releasing resources throughout the lifetime of a Glow application.

Applications MAY discover new requirements at runtime, configure their own dependencies and expose configurable bindings to users and authorized orchestration services. A binding is a mutable association between an application requirement and concrete resource references or a selection policy. It is independent of application execution identity and the lifetime of communication sessions.

Static manifests MAY describe initial requirements and configuration but SHALL NOT, merely by defining those initial values, restrict an application's ability to consume and provide additional resources at runtime. All actions remain subject to execution, resource and user authorization.

Dynamic binding is a resource-level application convention, not a new primitive in the Glow node protocol or a replacement for existing Firefly references.

MUST, SHALL, SHOULD and MAY express normative requirements of this draft. Example interfaces, type names, identifiers and manifest syntax are illustrative pending the Firefly IDL and authorization specifications.

## 2. Motivation

A useful distributed computing environment cannot assume that every dependency is known before execution or that all initial resource assignments remain appropriate.

A photo editor may initially receive a directory on a NAS. The user may later open a second library on a phone, choose a laptop directory for exports, request a scanner, or select a remote accelerator. Editing an already-open document should not necessarily stop when a new photo library is selected.

Similarly, a running media player can select a different audio sink, and an application can expose an additional Screen or document resource as its internal state evolves.

Glow SHALL support both declarative starting configurations and dynamic application behavior. Runtime configuration may be initiated by the application, the user or an authorized orchestration service.

## 3. Principles

1. **Runtime autonomy.** Applications can discover, acquire, consume, provide, replace and release resources without restarting where their semantics permit.
2. **Optional declarations.** A manifest is a useful description of initial requirements, preferences and provided capabilities, not an exhaustive list of runtime dependencies.
3. **Explicit indirection.** Bindings are mutable; concrete references are not transparently retargeted.
4. **Application awareness.** Rebinding is a semantic operation, not an arbitrary replacement of pointers by the runtime.
5. **Provider sovereignty.** Resource providers retain authority over permissions, leases, configuration and physical access.
6. **Separate desired and effective state.** A requested configuration need not yet be usable. Failures and fallback selections remain observable.
7. **Decentralization.** A central binding manager, picker or global scheduler is not required.
8. **Operation integrity.** Switching providers MUST NOT silently redirect existing operations or imply state migration, transactional handoff or exactly-once execution.
9. **Provider diversity.** Selection is based on compatible interface contracts rather than hardware, OS or physical attachment.

## 4. Conceptual model

| Concept | Meaning |
|---|---|
| Requirement | A capability contract an application wants to use |
| Concrete reference | Reference to a specific resource identity |
| Selection policy | Rules for choosing authorized compatible resources |
| Binding | Named association of a requirement with desired selection and effective references |
| Session | Ephemeral interaction, such as a file handle, presentation, lease or stream attachment |
| Binding authority | Single logical writer of binding configuration and its revision history |
| Target provider | Authority over operations against the referenced resource |

A concrete resource reference identifies a particular resource. It does not become an alias for a binding. Changing a binding does not mutate references already obtained from its previous target.

Binding names are scoped to a binding authority and application instance or durable application definition. A binding is not necessarily a separate Glow resource. A collection of bindings MAY be exposed through an ordinary resource interface.

Bindings do not alter address ownership, packet provider or lifecycle dependency. The ordinary Glow registry continues to be maintained by resource-owning nodes, with independent per-owner revisions. Operational changes in a binding do not normally cause registry changes. Creating or deleting an independently addressable resource still follows the core resource registration mechanisms.

Glow does not currently guarantee stable address migration between owning nodes. A logical binding may be resolved to a newly discovered resource, but it MUST be treated as a different concrete target; tag equality alone is not continuity of identity.

## 5. Requirements and discovery

A requirement SHOULD describe interface identity, supported versions, cardinality, mandatory constraints and optional preferences. A requirement MAY be needed at startup, optional, or created dynamically to fulfill an operation. Required means necessary to the relevant operation or readiness condition, not necessarily mandatory at process launch.

Illustrative IDL:

```text
struct ResourceRequirement {
    interface: InterfaceId
    compatible_versions: VersionConstraint
    cardinality: Cardinality
    constraints: List[Constraint]
    preferences: List[Preference]
}

struct Cardinality {
    minimum: u32
    maximum: u32
}
```

A maximum of one describes a singular slot. Collections are explicit, with deterministic order when order has meaning. Applications MUST specify whether all members or only a minimum number are necessary. Compatibility includes behavioral semantics, data format, access modes, limits and negotiated properties, not merely a matching name.

Existing Glow registry metadata and DNS tags support discovery. Tags are non-unique DNS hostnames under the cluster domain. Discovery can be stale and is not proof of availability, authorization or interoperability. Providers MUST validate access and capability compatibility at use or attachment time, even when discovery metadata looked compatible.

Transcoding, adaptation and aggregation are legitimate resource capabilities; insertion of an adapter is an explicit selection or an authorized policy action, not an assumption that incompatible interfaces are interchangeable.

## 6. Application declarations

An application may declare initial resource requirements and capabilities it commonly provides:

```text
application PhotoEditor {
    requires {
        libraries: List[Directory]
        export: Optional[Directory]
        accelerator: Optional[ComputeDevice]
    }
    provides {
        editor: Screen
    }
}
```

These declarations are neither exhaustive nor an automatic authorization grant. A supervisor MAY use them to offer initial configuration or evaluate readiness. An application can subsequently create a printing requirement, open a temporary directory, add a second library or obtain another Screen.

Startup-only configuration (for example arguments or environment variables) remains a useful bootstrap mechanism. GPE-004 does not require mutation of the environment variables of a running process. Runtime configuration uses application-defined state and optionally the standard binding interface.

Applications without declarative manifests MAY still discover and use resources. Applications without a binding management interface MAY manage all bindings internally.

## 7. Authority and initiation

Binding changes may be initiated by:

- the application itself, in response to its state or requested operation;
- the user, explicitly selecting or modifying a resource;
- an authorized orchestrator, applying policy or reconciling desired state.

For each binding collection there MUST be one authoritative configuration writer, potentially implemented inside an application, a durable process supervisor or a resource acting on the application's behalf. Multiple initiators submit requests to that writer; they do not independently overwrite copies. This is a logical single authority, not a network-wide central service.

The application MUST participate in determining whether a desired target can become effective and how an existing interaction transitions. A supervisor cannot declare a replacement active simply because it persisted the requested target. The target provider independently authorizes access and arbitrates leases.

When a supervised process exposes persisted bindings, its supervisor-owned desired process definition and application binding interface MUST share one authoritative desired configuration or a defined delegation arrangement. Neither MAY resurrect superseded defaults following restart. An app-managed transient override MUST be identified as such and cannot silently rewrite persisted configuration.

## 8. Selection and policies

A binding's desired selection MAY be:

| Selection | Semantics |
|---|---|
| Explicit | Specific concrete resource(s); no automatic substitution |
| Preferred | Ordered, explicitly allowed alternatives |
| Automatic | Select within authorized interface, capability and locality constraints |
| Interactive | Request a choice from an authorized user or UI service |
| Unbound | No target desired |

Hard constraints MUST NOT be silently weakened. Selection preferences are advisory and may be negotiated within the hard constraints.

A policy SHOULD distinguish selection authority, fallback permissions, switching conditions and whether a previous provider should be restored automatically. The implementation SHOULD avoid rapid repeated switching, unbounded searches and oscillation. The first interoperable implementation MAY support explicit selection only.

Illustrative configuration:

```yaml
bindings:
  audio:
    required_interface: AudioSink
    selection: preferred
    candidates:
      - stereo.home.example
      - desktop-audio.home.example
    fallback: approved_candidates_only
    restore_preferred: manual
  accelerator:
    required_interface: ComputeDevice
    selection: automatic
    constraints:
      memory_gib_min: 8
```

Names in this example are discovery selectors, not immutable identities. Candidate resolution MUST verify concrete resource identity, interface and authorization. A policy permitting a camera or audio output MUST NOT be interpreted as permission to use arbitrary cameras or speakers across the network.

## 9. Resource picker

A generalized resource picker is an optional ordinary Glow resource or local service. It can provide a user-visible selection interface through GPE-002 Screen and may render a DOM Screen using GPE-002.1. A central system-wide picker is not a requirement.

```text
resource ResourcePicker {
    Select(request: SelectionRequest) -> SelectionResult
}

struct SelectionRequest {
    requirement: ResourceRequirement
    purpose: String
    recipient: PrincipalRef
    suggested: List[ResourceRef]
}

variant SelectionResult {
    Selected { resources: List[ResourceRef] }
    Cancelled
    Unavailable
    Denied
}
```

The recipient MUST be authenticated and disclosure of results MUST be authorized for that recipient. A picker MUST NOT let a caller falsely impersonate another application or silently obtain a more privileged selection. Selection results should be distinguished from permission grants. If a picker also requests authorization, the authorization system MUST bind its consent to the actual recipient, resource, operations and scope.

User cancellation MUST NOT change an existing binding. A successful selection is a candidate until the binding authority accepts it and the application/provider establish effective access. Permission-bearing UI SHOULD be clearly attributable to the trusted compositor or authorization service.

A picker can specialize its presentation for any interface: directories, files, screens, cameras, audio sinks, compute resources, printers or arbitrary compatible services.

## 10. Standard binding management interface

An application MAY expose a standard Bindings resource for inspection, configuration and observation. The following illustrates a generic control-plane contract; the concrete reference and polymorphic type representation remain Firefly IDL decisions.

```text
resource Bindings {
    List() -> BindingSnapshot
    Get(id: BindingId) -> BindingInfo

    Define(request: DefineBinding, expected: BindingVersion,
           operation: OperationId) -> BindingResult

    Set(id: BindingId, desired: SelectionPolicy,
        expected: BindingVersion,
        operation: OperationId) -> BindingResult

    Unbind(id: BindingId, expected: BindingVersion,
           operation: OperationId) -> BindingResult

    Remove(id: BindingId, expected: BindingVersion,
           operation: OperationId) -> BindingResult

    Watch() -> Stream[BindingEvent]
}

struct BindingVersion {
    epoch: AuthorityEpoch
    revision: u64
}

struct BindingInfo {
    id: BindingId
    name: String
    requirement: ResourceRequirement
    desired: SelectionPolicy
    effective: List[ResourceRef]
    desired_version: BindingVersion
    effective_for: Optional[BindingVersion]
    state: BindingState
    persistence: PersistenceScope
    transition_policy: TransitionPolicy
    last_error: Optional[BindingError]
}

enum BindingState {
    Unbound
    Resolving
    Switching
    Active
    Unavailable
    Failed
}
```

Define creates a supported runtime slot or collection; it does not compel an application to implement arbitrary interfaces. A binding ID MUST be unique in the authority epoch, and removal MUST NOT permit stale operations to affect a replacement slot. Unbind changes selection to Unbound; Remove deletes the configurable slot, subject to application policy. A required slot may reject removal or unbinding or transition the application to a documented degraded state.

Set updates desired selection, not the concrete references held by existing operations. A Set result MUST distinguish acceptance of the desired update from eventual activation. Unsupported requirements, policies or transitions MUST be rejected explicitly or represented as a documented failed reconciliation, never falsely reported as effective.

An implementation MAY expose a subset of management operations, but MUST advertise those capabilities and MUST NOT silently ignore unsupported requests. Read and write permissions are independent.

## 11. Versioning and observations

The binding authority maintains an epoch and a strictly increasing desired configuration revision for its collection. Define, Set, Unbind and Remove use compare-and-set against that version. A stale expected version MUST produce a conflict, allowing clients to reread and retry deliberately. A no-op MAY return the existing version. All accepted changes MUST be serialized.

Durable desired state and its revision MUST be committed together. After ordinary restart, that committed desired version is retained; if authoritative history is lost, a new epoch is required before accepting further mutations. Transient authorities MUST use fresh epochs on restart.

Asynchronous reconciliation MUST carry the version of the selection it is trying to realize. An obsolete attempt MUST NOT activate an old selection after a newer incompatible desired update. Its resources must be reclaimed or retained only under an explicitly authorized current policy.

Operational events (including effective target changes, errors, availability and status) have a separate monotonically increasing observation sequence within an observation incarnation. The desired revision is not incremented merely to observe a health change. A snapshot carries both desired configuration version and observation cursor. Watch MUST begin with a coherent snapshot or equivalent revision-boundary handshake, followed by reliable ordered events. A reconnect or gap requires a fresh snapshot unless replay is explicitly supported.

These counters are local to binding authority; they are not Glow registry revisions or global logical time. Observers MUST NOT treat stale effective state as proof that a resource remains usable.

Mutating RPCs MUST define bounded retry deduplication (by principal, operation ID and payload or equivalent) or explicitly reject uncertain replay. Reusing an operation ID with different intent MUST fail. Clients MUST NOT blindly replay uncertain non-idempotent operations; after retry retention expires, they can inspect desired/effective state and choose a new operation deliberately.

## 12. Desired state and effective state

Desired selection represents intent. Effective references represent what the application has negotiated and currently considers usable.

Examples:

| Desired | Effective | Status |
|---|---|---|
| NAS library | NAS library | Active |
| Smartphone library | NAS library (previous authorized selection retained) | Switching |
| Smartphone library | Smartphone library | Active |
| Unreachable smartphone library | None | Unavailable |
| Preferred stereo | Approved fallback sink | Active, fallback indicated |
| None | Previous sink being drained | Switching |
| None | None | Unbound |

An implementation retaining an old effective reference MUST expose that fact, the version for which it was established and the reason it is retained. An application may continue selected old interactions during preparation or grace periods only if authorized by current policy. An explicit security revocation takes precedence and must not be delayed to achieve graceful handoff.

The effective state is ephemeral and cannot replace persisted desired configuration. If desired configuration is not yet realized, the application MAY retry, ask for another target, continue safely with an already authorized target or enter a degraded state.

## 13. Rebinding and handoff

The application defines the transition policies it supports for each requirement.

| Policy | Meaning |
|---|---|
| Immediate | New operations obtain the new effective reference; prior operations remain pinned unless explicitly cancelled |
| Graceful | Finish or drain designated in-flight work before switching |
| PrepareAndSwitch | Negotiate replacement before activating it, then retire previous access |
| Deferred | Switch at an application-defined safe boundary |
| RestartRequired | Desired state can change but activation requires an explicit authorized restart |

The normal transition is:

1. Record or accept the authorized desired selection.
2. Resolve and verify candidate reference(s) against mandatory constraints.
3. Establish access and negotiate configuration; obtain leases when required.
4. Verify the desired version is still current.
5. Commit effective references at an application-defined activation boundary.
6. Retire affected previous sessions and release no-longer-needed owned resources.
7. Report status and errors.

An implementation SHOULD retain previous operation where safe while a replacement is prepared. Some exclusive devices require a break-before-make transition: this limitation must be disclosed. A failed preparation MUST NOT be reported as a successful switch; a retained previous binding must remain explicitly visible.

For a collection, membership is committed as a defined effective set or a documented partial/minimum-cardinality state. Each active operation captures its relevant concrete reference(s) at the defined operation boundary.

The activation boundary is application-local: it does not imply atomic cross-provider effects or a transaction over the network. A handoff can have gaps, duplicate side effects or uncertain completion depending on the specific resource. Applications requiring stronger semantics must use a separate resource-specific protocol or report inability to satisfy them.

Existing file references, stream handles, leases and other interaction objects are not reassigned when a binding changes. The application may keep, drain, close or explicitly recreate them as appropriate. Releasing a binding releases only the access and resources owned by that binding; it does not revoke unrelated uses of the same provider or delete it from the registry.

## 14. Persistence and preference scopes

A binding MAY be scoped to an operation, a session, a durable application instance, a workspace or a user preference. These scopes describe the intended lifetime and ownership of configuration, not the validity of credentials or streams.

An operation or session binding is transient by default. Durable application bindings are persisted alongside or by reference from the existing desired process definition. Workspace and user preferences are policy inputs to selection, not automatic overrides of explicit application or session choices.

The proposed default precedence for compatible authorized choices is most-specific applicable explicit override, then application preference, workspace preference, user preference and application default. An authorization restriction or enforced safety constraint overrides any preference. A more-specific invalid explicit choice SHALL NOT quietly fall through to a different target unless authorized fallback was part of its policy.

An application SHOULD allow users to distinguish a one-time choice from a persistent default. Reconfiguring a user preference does not necessarily immediately rebind applications already using another resource. Any resulting switch follows the authorized application transition rules.

Only desired references or selection policies, compatible version, configuration and relevant scoped preferences are retained. Active streams, lease IDs, transport sessions and pending I/O are ephemeral. On restart, the application re-resolves and reauthorizes before obtaining new sessions. Credentials MUST NOT be persisted as plain configuration merely because a binding persists; durable grants require the separate credential/capability model.

The complete workspace model, preference storage, cross-application defaults and synchronization policies are candidates for GPE-005 and are not required here.

## 15. Dynamic provided resources and composition

Applications may also create and remove provided resources at runtime, subject to existing registration, authorization and lifecycle rules. A photo editor may expose an editor Screen, a resource for one open document and an image source for a preview.

A provided resource may be bound by another application. Deletion or unavailability of that resource triggers ordinary failure handling and optional re-resolution; it does not rewrite other applications' binding definitions.

A binding is not itself a lifecycle dependency. A declared dependency MAY affect startup readiness and supervision, but its creation, removal or replacement does not automatically destroy the provider. Explicit lifecycle dependency semantics remain authoritative.

Resource graph composition can form chains and feedback loops. Implementations resolving dependencies SHOULD bound recursive discovery, detect unsatisfiable startup dependencies and distinguish valid interactive cycles from deadlocks. No general distributed dependency solver is mandated.

## 16. Security, concurrency and failure

Peer admission, discovery, binding inspection, binding mutation, provider access, delegation and process management are distinct permissions. A resource reference, binding ID, tag or selection result alone does not grant authorization. Applications may only self-configure within user-approved or policy-approved scope.

The binding authority MUST validate requester identity, scope, expected version, candidate compatibility and allowed transition. The target provider MUST independently validate credentials, leases, attachment and capability restrictions according to Firefly and, where applicable, GPE-003. Delegation remains subject to future explicit capability rules; an orchestrator cannot assume it may transfer arbitrary stream handles or grants.

Network timeout and partition are not authoritative deletion and do not establish that a previous effect never occurred. The authority MUST bound pending negotiations and release abandoned tentative access. Leases and revocation MUST be honored locally at the target. Stale callbacks, grants and stream events MUST be associated with their originating binding version/session and MUST NOT activate superseded work.

Implementations MUST NOT automatically replay uncertain state-changing operations against a new target. For example, an uncertain save to one directory cannot become a save to a newly selected directory without a new application decision.

Sensitive discovery metadata and selection history SHOULD be disclosed only as necessary. A picker, compositor or orchestrator MUST NOT smuggle unrestricted credentials to untrusted application content. Binding status and audit records SHOULD identify requested versus effective selection, initiator and failure reason while avoiding unnecessary credential logging.

## 17. Reference use cases

### Photo editing

1. The application starts with a library binding to a NAS Directory.
2. The user opens a concrete File reference and begins editing.
3. The application requests a new Directory via a resource picker, or the user changes its library binding externally.
4. The new library is resolved, authorized and made effective without restarting the editor.
5. Future library browsing targets the new Directory; the existing document remains attached to its original File.
6. Save writes to the original authorized File; Save As is a separate destination selection. If original access is lost, the app reports the failure and offers a new explicit destination.
7. The user requests printing, creating a temporary requirement for a compatible Printer. The binding is released when the print interaction is complete.

### Audio handoff

A media player binds audio to a laptop sink. The user selects a stereo attached to a phone. The player negotiates compatible format and permitted playback, acquires the required lease, establishes a new stream and switches at a safe playback boundary. Old stream closure and lease release do not terminate the playback process. The application reports any audible gap or failed transition; simultaneous audio outputs require explicit support.

### Runtime self-configuration

A photo editor discovers that a requested filter can use GPU acceleration. It creates a temporary requirement, selects an authorized compatible ComputeDevice under a resource policy, performs the task and releases its session. It may decline an accelerator or use an authorized CPU alternative if unavailable. No manifest mutation or central manager is required merely to create that runtime dependency.

## 18. Implementation and acceptance

1. Implement application-managed named requirements, explicit selection and concrete reference handling in a Firefly client SDK.
2. Implement the optional Bindings resource with revision-checked mutations, status observation and durable desired-state integration.
3. Implement a generalized resource picker and a photo editor demonstration with multiple directories, Save and Save As, runtime-created requirements and no process restart when supported.
4. Implement a device switching demonstration using GPE-001 streams and GPE-003 leases; inject conflicting updates, disconnects and rejected handoffs.
5. Add preferred and automatic policies, bounded fallback, user preferences and workspace integration incrementally.

Core conformance tests:

- Application starts with or without a manifest and creates a new authorized requirement at runtime.
- Explicit binding rejects an incompatible or unauthorized candidate and does not silently substitute another target.
- Rebinding a directory leaves old open File references unchanged; new operations use the new effective directory.
- First successful selection and cancelled picker selection are distinguishable; cancelled selection preserves previous state.
- Concurrent writes with the same expected revision cannot both commit incompatible desired updates.
- An older asynchronous negotiation cannot activate after a superseding update.
- A retried mutation does not create multiple slots, sessions or grants by accident.
- Watch begins with coherent state; a disconnect or missed event is recoverable through a fresh snapshot.
- Failed replacement either preserves authorized previous operation with explicit status or enters a reported unavailable state.
- Revocation and expired leases prevent stale access; unrelated consumers are unaffected by release.
- Durable desired configuration survives restart; actual sessions are reacquired and not silently replayed.
- Explicit unbind and runtime slot removal are distinct and obey application policy.
- Provider discovery, temporary absence and actual deletion are not confused.
- Instances defined on different nodes can bind to each other's capabilities subject to compatibility and permissions.

This proposal does not change Glow Phase 1 (identity, registry synchronization and peer connectivity). Binding support is a higher-level resource/application extension.

## 19. Open decisions and proposed resolution

Deferred decisions include precise Firefly representation of typed or dynamically checked resource references, interface/version compatibility rules, authorization and delegation, exact binding API and error encoding, operation ID retention, scope storage and precedence overrides, selection constraints syntax, runtime SDK conventions, collection reconciliation and resource-specific transactional handoff.

Adopt dynamic resource binding as a fundamental application-model convention in Glow. Keep initial manifests optional and non-exhaustive. Distinguish mutable desired selection, effective configuration, concrete references and ephemeral I/O sessions. Allow application, user and authorized orchestration requests under one binding authority. Preserve provider authority and require explicit, application-aware rebinding, including transparent reporting of limitations.

No centralized binding infrastructure, mandatory global manifest, automatic reference retargeting or stable resource migration is introduced.
