# GPE-006: Identity, Domains and Authorization

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft 0.1 for review |
| Category | Cross-cutting resource contracts |
| Foundation | Glow Architecture Specification, GPE-001 through GPE-005 |
| Related work | GPE-007, Replicated Resources (proposed) |

## 1. Purpose

A family member should be able to select the living-room television on an ordinary evening without asking its owner for a new grant. If someone is already watching, the television should respect the active session. Playing a private film should expose only the selected presentation to the TV. The household should gain no general access to the viewer's library.

Glow supports this through persistent membership, explicit enrollment of shared resources, and provider enforcement. A personal installation is the smallest deployment, with one user and one administrative domain. Temporary sharing remains available without household membership.

MUST, SHOULD and MAY express normative requirements of this draft. Examples and Firefly signatures illustrate semantics. Credential formats, wire encodings and security protocol implementation are deferred. The base profile assumes trusted providers, authenticated callers and protected communications. It cannot protect plaintext from a compromised host processing it.

## 2. Boundaries

| Concept | Question | Authority |
|---|---|---|
| Overlay | Which nodes may connect and route packets? | Each node's admission policy |
| Domain | Which members, groups and common policies apply? | Domain authority |
| Discovery | Which resource metadata may be disclosed? | Registry trust boundary and discovery provider |
| Resource access | Which operations may this actor perform? | Target provider enforcing applicable policy |
| Environment | Which choices has the user saved? | GPE-005 environment provider |
| Workspace | Which resources has the user grouped for an activity? | Environment provider |
| Binding | Which target has the application selected? | GPE-004 binding authority |
| Lease | Who may exercise a contested capability now? | GPE-003 device provider |

These boundaries may overlap. A household can use one overlay for several personal environments. A principal can belong to several domains. The administrative Domain is independent of the cluster DNS domain. A tag, network location, address, workspace entry or authenticated peer connection alone MUST NOT grant resource access.

GPE-006 adds administrative authority to the existing distinctions among address ownership, packet provision and lifecycle dependency. For a photo directory on a NAS, the NAS node owns the address, the filesystem service handles requests, a storage definition may govern lifetime, and Alice may administer sharing. Only the owning node edits its registry records. Administration is bounded by the hosting provider's policy.

## 3. Principals and credentials

A principal is an actor with a stable identity within a trusted identity authority. A principal reference MUST identify both the authority and its local identifier, or provide equivalent unambiguous identity. Names are mutable display data. Implementations MUST prevent reassignment of a retired identity to an unrelated actor.

| Subject | Meaning |
|---|---|
| User | A person using one or more enrolled credentials |
| Application instance | A distinguishable running application with scoped authority |
| Service | An independently authorized background workload |
| Node | A node acting on its own behalf |
| Guest | An identified visitor with bounded access |
| Group | A domain-scoped policy subject containing principals. It does not authenticate independently |

A node's existing Ed25519 identity authenticates the node. A user credential establishes who is acting through it. Multiple users may share a node and one user may enroll several devices. Credential enrollment MUST require an authenticated approval path. A new credential MUST be independently identifiable and revocable. A shared computer MUST isolate each user's sessions, stored grants and private environment views.

For a delegated call the provider MUST distinguish the immediate actor, the principal represented, the recipient of any grant and the authenticated transport peer. The caller cannot establish these identities merely by filling fields in an RPC request. If a runtime cannot isolate two applications, it MUST disclose its actual trust boundary and MUST NOT claim per-instance isolation.

Revoking a lost phone credential invalidates authority derived from that credential under §9. Other independently enrolled credentials remain usable. Account recovery and replacement of a lost administrative credential require a separate trusted procedure. The base profile assumes an initial administrator established through trusted local setup.

## 4. Domain resource

A Domain is an ordinary Glow resource exposing one logical authority for membership, groups and domain policy. A relying provider MUST pin or otherwise verify the domain identity and its authority through trusted enrollment. A DNS name or unverified registry entry is insufficient for bootstrap.

~~~text
resource Domain {
    Read() -> DomainSnapshot
    Invite(request: InvitationRequest, expected: Version,
           operation: OperationId) -> Invitation
    Accept(invitation: InvitationRef, operation: OperationId) -> Membership
    Apply(expected: Version, operation: OperationId,
          changes: List[DomainChange]) -> CommitResult
    Watch() -> Stream[DomainEvent]
}

struct Version { epoch: AuthorityEpoch, revision: u64 }

variant DomainChange {
    CancelInvitation(id)
    SuspendMember(id)
    ReinstateMember(id)
    RemoveMember(id)
    CreateGroup(id, name)
    SetGroupMembers(id, members)
    DeleteGroup(id)
    SetCollectionPolicy(collection, policy)
    ApproveEnrollment(collection, resource, scope)
    WithdrawEnrollment(collection, resource)
    SetAdministrators(principals)
}
~~~

Read and Watch expose only authorized views. Invitations bind the intended recipient, domain, permitted initial groups, expiry and single acceptance. Acceptance verifies the authenticated recipient and atomically consumes a current, unexpired invitation. A cancelled, expired or previously consumed invitation cannot admit another principal. A retry of the original successful operation returns its prior outcome if still disclosable.

Active membership enables domain rules. Suspension disables membership-derived authority while preserving the record. Removal invalidates the membership incarnation and its group assignments. Rejoining creates a fresh incarnation. An old membership grant MUST NOT revive automatically. Direct, independent grants are evaluated separately. An administrator removing a member SHOULD be shown independent access paths that may remain, where authorized. Blocking all access requires an applicable denial or removal of all applicable paths.

The base profile uses flat groups of active members. Administrative changes MUST preserve at least one authorized administration or explicit recovery path. Domain administrators manage domain state. Resource policy sets the limit of their control over enrolled resources.

## 5. Resource enrollment and inheritance

A collection groups resources for administrative policy. A workspace groups entries for navigation. A room or tag may help locate devices. Only approved policy enrollment confers inherited access.

Enrollment requires both domain approval and target-administrator consent. Each side records the domain, collection, verified resource identity, enrollment incarnation and maximum permitted operations. The provider MUST apply inherited rights only where both approvals match and remain valid. Either side can withdraw participation. A provider can immediately suspend its local enforcement of inherited allows. Re-enrollment uses a fresh incarnation. The base profile does not require an atomic write across authorities.

For example, the administrator enrolls a TV in Common displays with a ceiling of Inspect, Present and RequestControl. A household member receives these operations as soon as both approvals and membership are effective. A later policy edit adding Administer cannot expand the ceiling. Moving a similar television into the same room or assigning the same tag confers no such access.

| Household subject | Common displays | Family photos | Private camera |
|---|---|---|---|
| Active members | Inspect, Present, RequestControl | Browse and read if separately enrolled | No inherited access |
| Media managers | Same as members | Contribute where approved | No inherited access |
| Visitor | Explicit time-limited playback grant only | None | None |

A domain collection policy can apply to future enrollments. Newly discovered hardware starts without inherited grants. A setup flow MAY combine enrollment with the user's decision to add a device to a household.

## 6. Permission model and decision procedure

Profiles define versioned permissions, their applicable objects and their mapping to methods and arguments. Examples include Directory.Read, Directory.Create, Screen.View, Screen.Interact, Display.Present, Playback.Pause and Camera.Capture. A request may require multiple permissions. Unknown operations and unmapped mandatory constraints MUST fail closed.

A provider MAY expose a companion AccessControl resource with policy inspection, revision-checked policy editing, grant issuance, grant listing, revocation and authorized event observation. Permission to inspect usage, administer policy, delegate rights, execute code and operate the device are separate. No implicit superuser privilege follows from network administration.

For each requested operation the enforcing provider MUST perform the following checks, or an equivalent decision.

1. Authenticate the actor and establish the target identity, operation, arguments, recipient, relevant session and claimed delegation.
2. Enforce platform restrictions, local user consent, provider limits and applicable mandatory constraints. Reject missing or stale authority evidence according to §9.
3. Identify applicable direct grants, active group or domain grants within approved enrollment ceilings, and valid delegated grants. Evaluate the principal, target, operation, time, audience and context of each path.
4. An applicable mandatory denial overrides an allow within its declared scope. An absent allow in one domain is neutral for independent paths. A rule limited to one enrollment cannot veto unrelated authority outside that scope. A provider-wide denial covers every path at that provider.
5. Require a complete valid authorization path for each required permission. Constraints from separate paths MUST NOT be combined to manufacture a broader grant. For example, read access to folder A and write access to folder B do not permit writing to A.
6. Apply any required lease, session ownership, quota or focus checks before accepting effects. Return a decision with an appropriate reason, limiting sensitive disclosures.

The default is denial. An authorization decision permits an operation under stated conditions. A device can still be busy or unavailable. A failed operation MUST NOT cause fallback to a more privileged actor.

## 7. Application authority and delegation

An access policy can express persistent rights. A scoped grant allows a particular recipient to exercise an approved subset. The following is the logical content of a grant, independent of how proof is represented.

~~~text
struct Grant {
    id: GrantId
    issuer: AuthorityRef
    recipient: PrincipalRef
    audience: ProviderRef
    target: ResourceScope
    operations: Set[Permission]
    constraints: Constraints
    valid_until: Optional[Instant]
    delegation: DelegationLimit
    dependencies: List[AuthorityEvidenceRef]
}
~~~

The issuer MUST verify authority to grant the requested rights. Ordinary use does not include delegation. A child grant MUST narrow or preserve the scope, lifetime, audience restrictions and remaining delegation depth permitted by its parent. Further delegation is disabled by default. Delegation chains MUST be bounded and acyclic. A child cannot survive invalidation of any required ancestor beyond the freshness bound in §9.

A GPE-004 picker can combine selection and authorization in a single trusted interaction. It MUST identify the receiving application, requested operations, target and duration. Selecting a directory gives the application only the approved scope. A grant for an individual file cannot silently become a library binding. Cancelling leaves existing bindings and permissions intact.

A service acting under its own standing authority MUST distinguish those operations from actions performed on behalf of a user. A user-controlled request MUST NOT silently invoke broader service privileges. Where audience, downstream purpose or cross-domain transfer constraints cannot be enforced, the provider MUST refuse operations requiring those guarantees. Once a recipient holds plaintext, Glow alone cannot guarantee that no copy is made.

## 8. Sessions, streams and shared devices

For a typical playback request, the shell discovers the TV, selects it through GPE-004, obtains scoped presentation access for the player, and requests any GPE-003 lease. The player supplies an authorized stream to the TV. The TV needs no access to the user's entire storage resource. Physical observers can see and hear content presented in the room. A shell SHOULD identify the destination before sending sensitive content.

The provider arbitrates conflicting requests under its declared policy. A household may choose request-to-take-over for the TV, a shared queue for music and first-come scheduling for the printer. Permission to ask for control does not preempt the current lease. Exact takeover prompts and playback controls belong to device and application profiles.

A shared PlaybackSession MAY expose Pause or Enqueue to household members while the player holds the device lease. Bob can pause Alice's movie if the session authorizes him. His ability to pause does not imply access to Alice's source file, application Screen, workspace or private controls. Removing Bob's control access need not stop playback under Alice's independent authority.

GPE-001 stream attachments MUST verify the recipient, role and scope. Active sessions MUST remain associated with the authority on which they depend. If that authority lapses, the provider MUST stop accepting new affected operations, invalidate stale queued work where feasible and terminate or restrict affected sessions. Input loss follows GPE-002 cleanup rules. Unrelated grants and sessions remain intact. Reconnection rechecks current authority. Prior completed effects and data already delivered cannot be recalled.

## 9. Freshness, revocation and partitions

Each provider MUST define a freshness policy for each protected operation and ongoing interaction. This draft proposes two modes.

| Mode | Admission and continuation |
|---|---|
| Current | Obtain an authoritative decision for each new action. Deny if the required authority is unreachable. Continuous operations require a separately defined finite revalidation interval or per-unit checks. |
| Bounded | Accept previously validated evidence only within an explicitly configured maximum age and all applicable grant, credential, policy and lease deadlines. After that, revalidate or stop. |

Membership edits, policy changes, enrollment approvals and issuing new delegated grants require current authority in the base profile. An enrolled TV MAY allow bounded offline playback if both provider and domain policy allow it. Unspecified freshness defaults to Current. A continuous interaction without a defined continuation policy MUST NOT continue indefinitely under an admission check.

The strictest applicable bound wins. Each decision MUST retain the evidence versions, relevant dependencies and validity deadline. Passing cached evidence through another replica or refreshing a local cache MUST NOT restart its original validity window. If elapsed time, expiry or authority continuity cannot be established, the provider MUST revalidate before relying on the evidence. A missed watch cannot prove that nothing changed.

A committed revocation invalidates the affected authority for subsequent current decisions. A provider learning of revocation MUST enforce it immediately for affected local uses even if cached evidence has time left. Other disconnected providers can enforce it only when notified or when their permitted evidence expires. Administrators SHOULD see this distinction when revoking access. Acknowledgment of a domain mutation says nothing about whether every provider has already stopped an active stream.

**Example.** A TV accepts membership evidence with 60 seconds of validity at time 0 and loses contact. Bob is removed at time 20. If no earlier deadline applies, the TV may honor that evidence for at most 40 more seconds. Receiving a cached copy at time 50 cannot extend validity to time 110. A revocation notification at time 25 ends dependent access then. These numbers illustrate the contract and are not defaults.

Revocation of one credential, removal of a membership, revocation of a grant and a provider-wide denial have different scopes. The provider MUST cease reliance on invalid evidence. Continuing under independent authority requires a fresh applicable decision and must respect user intent and recipient scope.

## 10. Consistency and recovery

A Domain has one logical history of administrative changes. In the base implementation a single durable authority serializes writes. A replicated implementation MUST provide equivalent externally visible semantics for current reads and writes. GPE-007 may supply that machinery later.

- Validate authorization against current policy at the mutation's serialization point. A stale administrator cannot authorize a new grant through an old replica.
- Compare the expected version, validate the entire batch and commit atomically. Concurrent incompatible changes against the same version cannot both succeed. Successful changes advance a durable revision within the authority epoch.
- Deduplicate retries by authenticated actor, operation ID and payload within a declared retention window. Check a matching retry before treating its original expected version as a conflict. Reject ID reuse with changed intent. After an uncertain outcome, reread or query status before retrying outside that window.
- Read provides a coherent authorized snapshot. A Current read must include all mutations acknowledged before the read began. Concurrent operations must admit a single ordering consistent with real time. Explicit historical snapshots MAY be offered for bounded use with provenance and age.
- Watch begins with a coherent snapshot followed by ordered changes or replacement views. A gap, overflow or epoch mismatch requires refresh. Views MUST avoid disclosing hidden changes. Losing watch access ends the affected subscription.
- Ordinary restart retains committed history and revision. Loss or restoration of older state requires an explicit recovery procedure with a new epoch, invalidation of prior evidence and reconciliation of missing revocations before resuming authority. A new epoch alone cannot make a rolled-back membership list trustworthy.

Domain revisions, target-local policy versions, binding versions and Glow registry revisions are independent. Providers MUST validate each relevant dependency. No atomic transaction across unrelated authorities is implied. A provider requiring a stronger end-to-end ordering than the available evidence permits MUST decline the request.

## 11. Discovery, sharing and multiple domains

The base deployment assumes that admitted registry replicas are trusted to receive all replicated metadata. In a household, shells can restrict what individual users see, but a node administrator with registry access may still see names, tags and addresses. A Discover permission cannot erase that exposure. Sensitive metadata MUST stay out of any registry whose participants are not authorized to receive it.

An invitation to use a speaker does not enroll a visitor's device as a full registry peer. A guest needs an already permitted access path, such as a trusted household shell or a constrained provider endpoint. New routing, confidential registry projections and federation across independent overlays are deferred. Simply filtering changes from the current per-origin sequence could break contiguous synchronization.

A user can navigate personal, home and work resources in one GPE-005 environment. Each target retains its policy. Sharing a workspace permits only the approved view or changes to its entries. Granting access to each underlying target is a separate decision. A policy permitting a work document to be viewed locally may still forbid sending it to the household TV. The shell MUST identify the actual consuming application and destination when requesting such authority.

## 12. Failure behavior and accountability

Providers SHOULD distinguish denial, missing consent, stale evidence, unavailable authority, version conflict and device contention for authorized callers. Responses MUST avoid leaking hidden resources or membership data. An unavailable authority MUST NOT be interpreted as a permission grant, deletion or proof of revocation.

Providers SHOULD record administrative changes and consequential authorization decisions with the actor, represented principal where relevant, scope, decision, policy versions and operation ID. Audit access requires its own permission. Logs MUST exclude reusable credentials and unnecessary private payloads. Storage, retries, outstanding invitations and event streams require bounded resource policies.

## 13. Acceptance cases

| Scenario | Expected behavior |
|---|---|
| One user enrolls a second device | It can use approved personal resources without sharing the first credential |
| Two users share one laptop | Switching users gives no access to the other user's applications or grants by default |
| A family member selects an idle enrolled TV | Standing membership suffices within the approved scope |
| Bob requests a busy TV | Provider arbitration preserves the current lease until a permitted transition |
| A private TV receives the living-room tag | No household grant is created |
| A collection policy expands beyond enrollment | The target's enrollment ceiling still applies |
| A visitor receives a temporary playback grant | No household membership, unrestricted discovery or administrative access follows |
| A guest invitation is cancelled or consumed twice | No new membership is created by the invalid attempt |
| An editor receives one File | It cannot use the grant to browse sibling files |
| A child grant requests greater rights | The grant fails |
| An administrator is removed while another request is in flight | Authorization follows the committed order, including for a retried request |
| A removed member rejoins | Old group assignments and grants tied to the prior membership stay invalid |
| A phone credential is revoked | Dependent sessions stop within their freshness contract. Other independent credentials survive |
| The TV is partitioned during removal | Cached evidence cannot outlive its original deadline |
| A stale provider rejoins | It cannot authorize Current operations from the old snapshot |
| A workspace is shared | Unauthorized targets remain inaccessible and private metadata is filtered |

## 14. Delivery and open decisions

Start with local bootstrap, one personal domain and a single durable provider. Add household enrollment, two users on one node and a TV with takeover arbitration. Exercise guest expiry, application grants, removal under partition and current-read failures before adding replication. These stages leave Glow Phase 1 unchanged.

Candidate follow-ups cover credential enrollment and recovery, policy representation, delegated grant proofs, application isolation and consent, guest access, and private discovery or federation. Open decisions include the exact credential and principal encoding, authorization transport, interoperable action identifiers, clock assumptions, freshness limits by profile, administrative recovery and limits on grant chains. The base draft proposes flat groups, explicit enrollment ceilings, scoped denial precedence and non-delegable grants by default.

## 15. Requirements handed to GPE-007

A replicated Domain needs a verifiable logical identity independent of current endpoint addresses, durable committed ordering, current reads, explicit bounded snapshot reads, replay-safe administrative operations, and authenticated changes to replica membership. The system must distinguish a household member from a voting replica. Admitting a user must never implicitly turn their phone into a voting authority.

A replica can be reachable while unable to prove its state is current. Such a replica may help with discovery or eligible bounded reads, but MUST decline or forward current decisions. Changing endpoints must preserve the identity, authorization scope, consistency requested and operation ID. A failover must never silently become a GPE-004 rebind to another Domain.

**Proposed resolution.** Adopt persistent administrative domains, explicit enrollment of shared capabilities and scoped application grants. Preserve provider control over physical access. Keep the personal installation simple, path-specific authorization explicit and the cost of stale decisions visible.
