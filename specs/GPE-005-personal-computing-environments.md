# GPE-005: Personal Computing Environments and Workspaces

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft for review · 0.1 |
| Category | User environment and resource interfaces |
| Foundation | Glow Architecture Specification, GPE-001 and GPE-004 |
| Related profiles | GPE-002, GPE-002.1 and GPE-003 |

## 1. Purpose

A user opens Glow on a phone while a photo editor runs on a home server. They should be able to find the image they were editing, resume the existing editor, or open the original file in a different application. Each choice has a different meaning. Resuming the editor may reveal unsaved work. Opening the file again may show only the last saved version.

This proposal gives shells a common way to express those choices. It defines what the user organizes, what a shell remembers locally, how applications advertise actions, and how to resume work safely when a provider disappears.

The central rule is **preserve the user's choice of target and action across devices**. The shell can adapt the presentation to each device. It must ask or follow explicit policy before substituting a different target or action.

MUST, SHOULD and MAY express requirements of this draft. Interface sketches describe logical contracts. Names, generic syntax and serialization remain provisional pending Firefly IDL. Sections 3–12 specify behavior. Examples and implementation stages are informative.

## 2. Scope

GPE-005 uses ordinary Glow resources and Firefly operations. It requires no global desktop server, new registry record type or mandatory visual layout. A browser shell, native compositor and command-line client can use the same environment. A user MAY have multiple environments and simultaneous shell sessions.

The base profile covers environment storage, workspaces, navigation, preferences, inspection and activation. Graphical presentation uses GPE-002. DOM rendering, devices, content indexing and rich introspection are optional. Authentication and grant formats, package distribution, resource migration and distributed offline merging belong to separate specifications.

## 3. Abstractions and ownership

| Abstraction | What it represents | Who controls it |
|---|---|---|
| Principal | An authenticated actor, such as a user or an application acting with delegated rights | Access policy recognizes the principal independently of the current node |
| Environment | A durable, addressable collection of user choices | Its authorized environment provider |
| Workspace | A named collection of entries and scoped preferences within an environment | The environment provider in the base profile |
| Entry | A named reference or selector, optionally paired with a preferred action | The environment stores the entry. Its target retains its own authority |
| Shell | An application for browsing, searching, launching and organizing resources | Its implementation and current user |
| Shell session | One client's current navigation, active workspace and local presentation state | That shell instance |
| Handler | An advertised application capability for performing a typed action | An application package or running instance |
| Compositor | A client that presents Screens and routes authorized input | The local presentation client, subject to provider permissions |

An Environment is a Glow resource. A Workspace and Entry have stable IDs within that environment. Their names are editable labels. Renaming or moving an entry MUST preserve its ID. Copying it creates an independent entry referring to the same target. Deleting an entry or workspace MUST NOT delete the target, release another client's lease or stop a process. IDs MUST NOT be reused within an environment incarnation.

A provider MAY expose a workspace separately as a resource for sharing. It MUST preserve the same underlying workspace identity, policy and revision authority. Shared editing across independent authorities is outside the base profile.

### 3.1 Where state lives

| State | Authoritative location | Reopening an environment |
|---|---|---|
| Favorites, workspace entries, saved searches and handler preferences | Environment | Fetch the current authorized snapshot |
| Active workspace, navigation history, local window bounds and focus | Shell session | Restore locally if desired |
| Saved layout hints or explicitly saved resume targets | Environment, optional | Adapt to local displays and revalidate each target |
| Desired process definition and restart policy | Process supervisor | Look up the existing definition |
| Actual process, open document state and unsaved edits | Running application or its recovery service | Reconnect or use explicit application recovery |
| Desired and effective application bindings | GPE-004 binding authority | Inspect current status before proposing changes |
| Presentation, input lease and stream handles | Screen or device provider | Obtain fresh authorized sessions as needed |

The environment stores references to definitions and resources. It MUST NOT maintain a competing authoritative copy of process state or effective bindings. Storing a shortcut does not keep its target alive. A shell MAY run a compositor in the same process.

## 4. Environment access and bootstrap

A shell starts from an environment reference supplied by a trusted local configuration, an authorized chooser or an explicit user selection. Discovery MAY suggest environments. A shared tag, display name or node identity alone MUST NOT select a private environment without an approved association.

1. Authenticate the requesting principal using the available Glow authorization mechanism.
2. Resolve and verify the environment resource and the principal's permitted operations.
3. Read an authorized snapshot or start a watch that delivers one.
4. Choose a workspace locally. A saved default is a suggestion for new sessions.
5. Resolve visible entries lazily. Opening an environment MUST NOT itself launch programs, start capture, acquire input control or replay previous actions.

A shell with no configured environment SHOULD support browsing authorized resources directly. If an environment is unreachable, the shell MAY show permitted cached metadata with an explicit stale indication. It MUST distinguish unavailable state from an empty environment. Browsing independently reachable resources remains possible under their own permissions.

## 5. Data model

~~~text
struct EnvironmentSnapshot {
    environment: ResourceRef
    version: EnvironmentVersion
    default_workspace: Optional[WorkspaceId]
    favorites: List[Entry]
    workspaces: List[Workspace]
    preferences: List[Preference]
}

struct Workspace {
    id: WorkspaceId
    name: String
    entries: List[Entry]
    preferences: List[Preference]
    layout_hints: List[LayoutHint]
}

struct Entry {
    id: EntryId
    label: String
    target: Target
    preferred_action: Optional[ActionId]
}

variant Target {
    Resource(ResourceRef)
    Package(PackageRef)
    Instance(InstanceRef)
    Screen(ResourceRef)
    Selector(ResourceRequirement, SelectionPolicy)
    Search(Query)
}
~~~

Favorites are environment-wide entries. A workspace contains an ordered list of entries. A target MAY appear in several collections. An explicit reference, a directory-relative path and a selector have different resolution semantics. If a provider supports relative paths, the shell MUST show the directory and path, and treat reopening the path as a fresh lookup. It MUST NOT promise that the original file still occupies that path.

A concrete reference MUST carry or resolve enough identity information to detect a changed target. An address or a reused label alone cannot establish continuity. Instance references MUST distinguish a running incarnation from a durable supervised definition. Where the application cannot provide durable identity, the shell MUST mark the entry as temporary or potentially unresolvable.

Selectors describe permissible choices using GPE-004. A saved search returns a set of results and never implicitly chooses its first match. Labels, layout hints and preferred actions do not authorize execution.

## 6. Environment operations and synchronization

~~~text
struct EnvironmentVersion { epoch: Epoch, revision: u64 }

resource Environment {
    Read() -> EnvironmentSnapshot
    Apply(expected: EnvironmentVersion,
          request: OperationId,
          changes: List[Change]) -> ApplyResult
    Watch() -> Stream[EnvironmentEvent]
}

variant Change {
    CreateWorkspace(id, name)
    RenameWorkspace(id, name)
    DeleteWorkspace(id)
    SetDefaultWorkspace(optional_id)
    PutEntry(collection, entry, position)
    MoveEntry(entry_id, collection, position)
    RemoveEntry(entry_id)
    SetPreference(scope, key, value)
    ClearPreference(scope, key)
    SetLayoutHints(workspace_id, hints)
}

variant EnvironmentEvent {
    Snapshot(EnvironmentSnapshot)
    Changed(base_version, version, changes)
    ResyncRequired
}
~~~

Here a collection identifies favorites or a workspace. Preference scope identifies the environment or one workspace. Positions are zero-based in the resulting collection. A move removes the source before applying the destination index. PutEntry creates or updates an entry in the specified collection. Moving an existing entry between collections requires MoveEntry.

The environment provider serializes writes for each environment. It MUST validate authorization, expected version, IDs, positions, types and size limits. A batch applies in order to a staged state. Invalid operations or dangling internal links reject the entire batch. Unreachable external targets may remain as saved entries. Removing a default workspace requires clearing or replacing the default in the same batch.

A successful mutation commits the new state and a strictly increasing revision together. A stale expected version returns Conflict and the current authorized version. An invalid or denied request leaves state unchanged. A retry of the same principal, operation ID and payload within the advertised retention period returns the original outcome subject to current disclosure permissions. Reuse with different contents fails. After uncertain completion, clients reread before retrying outside that period.

Watch uses a reliable ordered GPE-001 stream. It begins with a coherent snapshot followed by changes based on the last delivered version. A provider with filtered visibility MAY issue a replacement snapshot to avoid leaking hidden changes. Missing revisions, a changed epoch, loss of synchronization or an overflow require a fresh authorized snapshot. Permission loss terminates affected observation. Providers MUST bound queues.

Ordinary restarts preserve the committed environment version. Restoring an older backup requires a fresh epoch. Environment versions are independent of node registry revisions and GPE-004 binding versions. A concurrent phone edit and laptop edit against the same version cannot both overwrite the same snapshot. The losing shell rereads and may reapply a still-valid nonconflicting edit. Conflicting edits require an explicit resolution policy.

The base profile has one logical writer per environment. Offline edits MAY be kept as local drafts. A shell MUST distinguish drafts from committed changes and check versions on reconnect.

## 7. Navigation and discovery

The shell presents the authorized resource graph through views. It SHOULD support entry points by workspace, interface, tag, node, application and running instance when the relevant metadata exists. A camera may appear in several views. Grouping by node MUST distinguish address ownership from the physical provider when that information is known. Unknown associations remain unknown.

| User action | Resolution |
|---|---|
| Browse a Directory | Ask the directory provider for its authorized children |
| Inspect a resource | Show available metadata, identity, interfaces, status and actions |
| Follow a concrete bookmark | Validate the saved target identity or report that it cannot be verified |
| Follow a selector | Resolve under GPE-004 constraints and show the actual choice |
| Open a saved search | Run the query again and display authorized results |
| Go back | Restore the previous navigation context without repeating a side effect |

Search MAY combine registry metadata, visible environment entries, package catalogs, running instances and authorized content indexes. Results SHOULD carry target kind, source, identity and freshness. A package, a running editor and a document with identical names remain separate results. Duplicate views of the same verified resource MAY be combined while preserving available actions. A partial search SHOULD identify inaccessible or unavailable sources where disclosure is permitted.

Content indexing is optional and separate from registry replication. A generic inspector MAY use Firefly metadata to present methods. Introspection alone cannot establish that invoking a method is safe. Search, inspection, previews and link parsing MUST NOT silently invoke application actions or start private capture.

Shell implementations MAY provide deep links. They MUST distinguish a concrete identity from a selector and a relative path. Links MUST NOT embed transferable credentials or grant authority through navigation. The wire syntax for Glow URIs is deferred.

## 8. Applications and typed actions

The shell distinguishes a launchable package, a durable process definition, a running instance, an application-provided resource such as a document, and a Screen. One package may have many running instances. An instance may offer several Screens or none.

A handler advertises a user-facing action applicable to a resource. Action identity and accepted target contract are interoperable. Human-readable labels may be localized. Example action names below are provisional.

| Target | Possible actions | Important distinction |
|---|---|---|
| Image File | View, Edit, Print | Editing requires different rights from viewing |
| Directory | Browse, Import | Import may create copies |
| Camera | Watch, Record | Recording requires a destination and appropriate authorization |
| Screen | Present, Request control | Viewing and input are separate permissions |
| Running instance | Resume, Inspect, Stop | Stopping affects other presentations |
| Package | Launch, Inspect | Launch needs an authorized execution host |

~~~text
struct Handler {
    id: HandlerId
    action: ActionId
    accepts: ResourceRequirement
    implementation: PackageRef | InstanceRef
    access_requested: List[Operation]
}

struct ActivationRequest {
    request: OperationId
    action: ActionId
    target: Target
    handler: Optional[HandlerId]
    disposition: Choose | ExistingOnly | NewInstance
    workspace: Optional[WorkspaceId]
}

variant ActivationResult {
    Presented(screen_ref)
    Activated(instance_ref, optional_result_ref)
    Pending(operation_ref)
    ChoiceRequired(candidates)
    Cancelled
    Failed(reason)
}
~~~

These are logical shell operations. A shell MAY provide them through a Firefly resource. A global handler registry is unnecessary. Package metadata and live resources MAY advertise support independently. Handler declarations do not exhaust the application's runtime capabilities.

### 8.1 Activation procedure

1. Resolve the requested target and confirm identity, freshness and authorization. A cancelled choice ends the request without changing defaults.
2. Match the requested action, interface version, required operations and mandatory constraints. Metadata filters such as media type can refine a match.
3. Apply an explicit handler choice or a compatible saved preference. If ambiguity remains, offer a chooser. **Open with** makes a one-time selection unless the user separately requests persistence.
4. Distinguish an existing instance from a new launch. ExistingOnly MUST NOT launch a replacement. A new launch requires independent execution authorization, package validation and an appropriate host.
5. Establish the recipient's authorized access. Pass only the selected reference and approved scope. A one-document activation MUST NOT replace an application's default library. Persistent reconfiguration goes through GPE-004.
6. Invoke the selected handler. A graphical result may be attached through GPE-002. A headless handler may return a resource, operation or completion without any Screen.
7. Report the actual result. Pending denotes accepted work awaiting completion. Presented requires a successful presentation attachment. A timeout after launch or invocation leaves the outcome uncertain. Query status or deduplicate by operation ID before repeating a potentially consequential action.

An invocation can succeed while presentation attachment fails. In that case the shell SHOULD expose the existing instance and offer another attachment attempt. It MUST NOT launch a duplicate merely to recover a missing presentation. Declining a later permission request does not undo work already performed. The shell reports any remaining instance or side effects.

## 9. Workspaces and preference resolution

A workspace is a durable user-defined view. It may group files, running instances, launchable packages, Screens, devices and saved queries. Membership alone creates no dependency, lease or permission. Changing the active workspace affects the requesting shell session by default. Other sessions continue independently.

A shell MAY hide or disconnect presentations when switching views under a disclosed policy. It MUST honor GPE-002 input release and never terminate a process solely because it left the current view. An entry can be removed from Photography while its target remains available in Development.

Two preference families are distinct.

- **Handler preferences** answer which application should perform an action on a target. Keys include action and compatible target type, optionally refined by a supported content type.
- **Resource preferences** answer which resource should fulfill a named application requirement. Values are GPE-004 selection policies.

For handlers, this draft proposes explicit one-time selection, then workspace preference, then environment preference, then an interactive choice. For application requirements, follow GPE-004's proposed order of explicit operation or session override, application preference, workspace preference, user preference and application default. Authorization and enforced constraints apply throughout. A missing explicit target cannot silently redirect to a different target.

The workspace context belongs to the initiating request. Opening the same application from another workspace MUST NOT mutate its other sessions' bindings merely because the active workspace differs. An application with only one global output binding MUST disclose that changing it affects every session and require an authorized global change. Where per-session output is supported, a local override can remain local.

An environment preference is an input to future selection. Changing a preferred speaker does not itself call Set on every running player. An explicit “apply now” operation MUST report individual GPE-004 outcomes, including refusals and pending transitions. No distributed transaction is implied.

## 10. Presentations and continuity

| Operation | Scope and effect |
|---|---|
| Hide | Changes local visibility. The shell releases or suspends input routing as appropriate |
| Disconnect | Ends this presentation session and releases its associated input state |
| Resume | Resolves an existing target and requests a fresh presentation or authorized activation |
| Close Screen | Requests application-defined closure if supported. The application handles unsaved changes |
| Stop instance | Requests process control from the responsible authority and discloses any configured restart behavior |
| Disable automatic restart | Changes durable desired state through the supervisor, subject to separate authority |
| Remove shortcut | Deletes only the organizational entry |

A shell MUST distinguish local actions from actions affecting other clients. If an application provides no close operation, the shell can still disconnect. A viewer may lack input access. A second device requesting control MUST use the provider's arbitration policy. A saved workspace never carries a live input lease.

An application MAY supply a durable resume reference with documented recovery semantics. A shell MUST distinguish live reconnection, application-assisted restoration and reopening saved content. It MUST NOT infer unsaved document recovery from a file path, process definition or package name. When an instance has restarted, an exact resume request reports that the original instance is gone or unverified. Starting a new instance is a separate choice.

Layout hints SHOULD express grouping, order and relative placement. Local compositors decide how to render them on phones, desktops or televisions. Focus, input routing, actual pixel coordinates and the current presentation profile remain local unless a separate coordination feature explicitly shares them.

## 11. Permissions and failure reporting

Authorization is checked independently for environment access, metadata disclosure, editing preferences, target use, execution, delegation, binding changes and presentation control. A shared workspace may reveal sensitive names and activity even where access to the targets is denied. Implementations MUST filter or redact unauthorized metadata, events, thumbnails and search results. An environment provider MUST NOT forward its own unrestricted authority to a handler. If scoped access for the intended recipient cannot be established, the action fails or requests authorization.

A shell SHOULD show the selected provider and recipient for consequential actions such as sending a private document to a remote editor or playing audio on a shared device. Providers enforce revocation independently. Shells MUST end affected interactions and clear restricted cached views when notified of access loss. A disconnected shell MUST NOT assume cached metadata establishes live authority.

| Condition | Required behavior |
|---|---|
| Unreachable provider | Preserve the entry, mark current availability unknown and offer retry |
| Verified deletion | Mark the target missing. Offer explicit removal or repair |
| Ambiguous selector | Apply authorized selection policy or ask the user |
| Denied access | Avoid leaking restricted details. Offer an authorized request path if available |
| No matching handler | Explain the missing capability and preserve the original target |
| Conflicting workspace edit | Reread current state and reconcile before writing |
| Uncertain action outcome | Report uncertainty. Do not retry blindly |
| Interrupted watch | Refresh before treating the local view as current |

## 12. Base conformance

A base environment provider implements Read, version-checked Apply and reliable Watch. A read-only client can consume authorized snapshots and handle stale state. A full shell supports workspace editing, inspection, handler selection, explicit activation and accurate distinction between reconnecting and launching. A graphical shell claiming presentation support follows GPE-002. A shell without graphical support may return a Screen reference to an authorized presentation client.

Implementations MUST advertise optional capabilities. The following acceptance cases define externally observable behavior.

| Case | Expected result |
|---|---|
| Two shells open one environment | Both see the same saved entries. Switching workspace on one leaves the other unchanged |
| Two writes target the same version | One commits. The other receives Conflict and cannot silently overwrite it |
| Watch disconnects across an edit | The next snapshot or verified continuation includes the committed change |
| An entry is copied, then removed from one workspace | The second entry and the underlying resource survive |
| The NAS is offline | Its bookmark remains. No unrelated directory is substituted |
| A phone requests resume after editor restart | The shell distinguishes the missing instance from the available package |
| A viewer lacks the control lease | Presentation can succeed while input remains unavailable |
| Launch succeeds but presentation fails | Retrying attachment does not start another process |
| Open with is cancelled | No handler runs and no preference changes |
| A workspace changes its preferred output | Existing global playback stays unchanged without authorized rebinding |
| A workspace is shared without file access | The recipient gains no file permission through the entry |
| A second resource has the original target's tag | A concrete bookmark does not silently follow the replacement |

## 13. Worked example — Photography

The home shell saves three entries in Photography. **Photo library** refers to a NAS Directory. **Edit photos** refers to a package. **Current edit** refers to a specific running editor Screen. The workspace prefers Photo Editor for the Edit action on image files.

On the bus, the user opens Photography on a phone. The shell reads the environment and resolves Current edit. The editor is still running, so the phone negotiates a presentation and separately requests input. Its narrow layout leaves the desktop arrangement intact.

The user browses a phone directory and chooses an image. The shell offers Edit with the selected handler. The existing editor can accept that individual File without replacing its library. If the user instead chooses “Use this folder as my library,” the application applies a GPE-004 change. The previously open document remains bound to its original File.

If the server disappears, Current edit becomes unavailable. The library may still be reachable. Opening the saved image elsewhere is a valid new action, but it does not recover edits that existed only in the unreachable process.

## 14. Implementation sequence and open decisions

A first implementation can use a single environment provider on persistent storage and two independent shell clients. Start with workspace entries, version checks and watch recovery. Add a Directory browser, an image handler and a Screen viewer. Exercise existing-instance activation before enabling automated launches. Add optional search providers and workspace preferences once the explicit paths work.

This proposal leaves the current Glow Phase 1 registry scope unchanged. It relies on the existing separation of registry ownership, resource provision and lifecycle, GPE-001 stream semantics, GPE-002 presentation sessions, GPE-003 provider arbitration and GPE-004 binding authority.

Open decisions include principal and delegation encoding, environment bootstrap conventions, durable instance and document identifiers, stable action names, URI syntax, package catalog format, offline conflict resolution and shared workspace policies. The proposed single writer, workspace IDs internal to an environment, session-local active workspace and handler precedence are reviewable design choices.

## 15. Proposed resolution

Adopt Environment as the durable user-facing resource and Workspace as its named organizational unit. Allow independent shells to navigate the same authorized resources, discover typed actions and reconnect to existing applications. Keep runtime effects under the control of the relevant application, provider and supervisor. Preserve the difference between selecting a resource, changing a preference and acting on a live session.
