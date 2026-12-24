# GPE-011: Distributed Filesystems

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft 0.2 for review · 20 December 2026 |
| Category | Resource interface and filesystem synchronization profile |
| Foundation | GPE-008 Versioned, GPE-009 Editable, GPE-009.1 ConcurrentEditable, GPE-010 Content-Addressed Storage |
| Related | GPE-001 Typed Streams, GPE-004 Dynamic Resource Binding, GPE-006 Authorization, GPE-007 Replicated Resources |

## 1. Decision

**One logical filesystem resource exposes a namespace and one ordered metadata history.** ReadableFilesystem provides observation and content access. Filesystem adds an atomic edit boundary. A native directory, archive or snapshot can therefore offer the common read contract without implementing mutation. Files and directories are objects within that namespace. A million files require one filesystem registration. A provider MAY additionally expose short-lived resources for open files and directories. Ordinary lookup, reading, editing and synchronization work without opening handles.

The unit of synchronization is the filesystem. The unit of conflict is a command’s dependency, such as a name in a directory or the current content of a file. The unit of binary reuse is a verified GPE-010 subtree.

MUST, SHOULD and MAY express requirements, recommendations and permissions. This draft proposes a portable baseline with regular files, directories, a single parent per non-root object and atomic conditional edits. Global declaration and method IDs remain for Firefly tooling to assign and publish.

## 2. Identity and namespace

| Value | Meaning | What preserves it |
|---|---|---|
| FilesystemId | Stable logical namespace, verified against its authority | Restart, route change and verified GPE-007 replica failover |
| FileId | Stable object identity scoped by FilesystemId | Rename, move, content replacement and ordinary rebase |
| ContentId | Immutable logical bytes | Copy, relocation and physical re-encoding |
| Revision | Committed filesystem state within a history epoch | Replay, history compaction and continuous failover |
| EditId | One immutable submission by an actor | Retries of the same method and batch |
| Open handle | Temporary resource bound to an authorized snapshot | Only the lifetime promised by its provider |

A durable object reference is the pair (FilesystemId, FileId). An IPv6 resource address locates an endpoint. Neither an address nor an ID grants access. A provider MUST establish the binding between its authenticated authority and the logical filesystem. Rebinding to a different filesystem starts a separate cache and journal. Independent writable clones require distinct filesystem identities.

The authority creates one permanent root directory. It has no parent and cannot be moved or removed. Every other live object has exactly one incoming directory entry. Every entry names a live object and belongs to a live directory. Following parents must reach the root without cycles. A name is unique within its parent.

Clients generate UUIDs for new objects, including offline. The provider MUST preserve accepted IDs and prevent reuse of retired IDs, including after compaction and recovery. Restoring an old filename creates a new object unless the original object still exists. Uncertain history recovery follows GPE-008 epoch rules. If identity continuity and non-reuse cannot be preserved, provision a distinct filesystem.

Names are well-formed UTF-8 strings of 1–255 encoded bytes. Reject slash, NUL, the single dot and double dot names. Compare exact UTF-8 bytes, case sensitively, with no normalization. Paths are derived presentation values. The root is displayed as /. Adapters for incompatible host naming rules MUST use a reversible mapping or report an explicit conflict. Never silently collapse two names.

## 3. Firefly data model

All declarations below belong to module glow.filesystem. Qualified types refer to the original nominal declarations. The IDL uses ordinary copyable values for persistent metadata. An object contains its kind and any regular-file payload. A separate entry describes placement.

~~~text
module glow.filesystem

struct FilesystemId { @1 id: UUID }
struct FileId { @1 id: UUID }

struct FileData {
    @1 content: glow.content.ContentId
    @2 size: u64
}

variant ObjectKind {
    @1 Directory
    @2 Regular(FileData)
}

struct FileObject {
    @1 id: FileId
    @2 kind: ObjectKind
    @3 modifiedAt: u64
}

struct EntryKey {
    @1 parent: FileId
    @2 name: String
}

struct DirectoryEntry {
    @1 key: EntryKey
    @2 target: FileId
    @3 modifiedAt: u64
}

struct Metadata {
    @1 object: FileObject
    @2 entry: Optional[DirectoryEntry]
}

struct FilesystemInfo {
    @1 id: FilesystemId
    @2 root: FileId
    @3 revision: glow.observation.Revision
}
~~~

FileData.size MUST match the verified logical length of its ContentId. Zero-byte files use the GPE-010 empty-content identity. A directory has no binary content. Metadata.entry is absent exactly for the root. EntryKey denotes a logical lookup key. Its declaration does not add a new Firefly Map key type.

The two modifiedAt fields are revision numbers in the enclosing filesystem epoch. FileObject changes on creation or content replacement. DirectoryEntry changes on creation or relocation. Adding a child leaves the parent object’s stamp alone. These stamps are neither timestamps nor independent counters. A parent object’s stamp cannot prove directory emptiness or unchanged subtree membership.

## 4. Operations and observation

~~~text
enum FileError {
    NotFound = 1
    NotDirectory = 2
    NotRegular = 3
    InvalidName = 4
    AccessDenied = 5
    Unavailable = 6
    InvalidRange = 7
    Closed = 8
}

variant FilesystemCommand {
    @1 CreateFile { @1 id: FileId  @2 at: EntryKey  @3 data: FileData }
    @2 CreateDirectory { @1 id: FileId  @2 at: EntryKey }
    @3 Move { @1 id: FileId  @2 from: EntryKey  @3 to: EntryKey }
    @4 SetContent {
        @1 id: FileId
        @2 expected: glow.content.ContentId
        @3 replacement: FileData
    }
    @5 DeleteFile {
        @1 id: FileId
        @2 at: EntryKey
        @3 expected: glow.content.ContentId
    }
    @6 RemoveEmptyDirectory { @1 id: FileId  @2 at: EntryKey }
}

variant FilesystemReply {
    @1 Created(FileId)
    @2 Moved(FileId)
    @3 ContentSet(FileData)
    @4 Deleted(FileId)
}

struct FilesystemChunk {
    @1 rows: List[Metadata]
}

struct FilesystemChange {
    @1 upsert: List[Metadata]
    @2 removed: List[FileId]
    @3 edit: Optional[glow.editing.EditId]
}

resource ReadableFilesystem :
    glow.observation.Versioned[FilesystemChunk, FilesystemChange] {

    Info() -> FilesystemInfo

    Stat(@1 id: FileId) -> Result[Metadata, FileError]

    Lookup(@1 key: EntryKey) -> Result[Metadata, FileError]

    ListDirectory(@1 id: FileId)
        -> Result[Reader[Metadata], FileError]

    Content() -> glow.content.ContentStore
}

resource Filesystem :
    ReadableFilesystem,
    glow.editing.ConcurrentEditable[FilesystemCommand, FilesystemReply] {
}
~~~

Info describes one coherent committed point. The inherited Version and Read use GPE-008. Only the writable specialization adds inherited Apply and Commit through GPE-009 and GPE-009.1. Both profiles expose a complete authorized namespace. The writable profile shares its edit and observation revision. A provider MUST NOT expose the global history to a caller lacking visibility. A restricted export can have its own authorized namespace and consistent revision contract. An unrelated filtered cursor cannot be passed as an edit base.

Stat resolves an ID. Lookup resolves one current mapping. Each returns a coherent row. Separate calls may observe different commits. ListDirectory returns the immediate children at one cut, in unsigned lexicographic UTF-8 name order. An empty listing ends cleanly with no rows. The stream may fail after opening. Never infer absence from an incomplete listing. Use Versioned.Read for a coherent multi-directory view. Content supplies an authorized GPE-010 store or resolver. Other providers may serve identical bytes under GPE-004 policy.

### 4.1 Capability and authority boundaries

Consumers needing only observation SHOULD bind to ReadableFilesystem. This includes read-only GPE-011.3 mounts. Clients requiring mutation MUST obtain Filesystem through a declared specialization or successful interface query and check authorization for the operation. Providers that cannot honor the transactional guarantees MUST decline that capability. An access-denied result can also occur on a supported interface. Capability discovery alone never authorizes a write.

A read-only provider may advance its history from native changes or import operations. A coherent immutable export may remain forever at one revision. A read-only view grants no command submission rights. Content retains the GPE-010 ContentStore return type for interoperability. The store MUST enforce independent access control on Write, inventory and any optional composition interfaces. Without separate authority, deny writes and clean up transferred endpoints. Uploading bytes never publishes a filesystem edit.

A published metadata revision describes the provider’s committed projection. The provider MUST disclose its freshness and content availability policy. An independently changing source can lag the projection. Providers must serve verified requested bytes or fail explicitly. Indexed availability alone cannot satisfy promises of retained snapshots, offline coverage or durable writable content. GPE-011.4 defines native export profiles.

### 4.2 Snapshot and replay

A complete snapshot contains exactly one row per live object, including the root. Chunk boundaries have no semantic meaning. Stage rows by FileId, tolerate children preceding parents, and reject duplicate IDs or entry keys. Validate rootedness, kind, stamps and referential integrity before atomic installation per GPE-008. Replace the old image, including removal of omitted objects.

One visible committed transition, including a reconciled external change, produces one FilesystemChange at the next global revision. Upserts contain complete final rows for created or modified objects. Removed contains identities deleted by this transition. The two sets are disjoint and contain no duplicates. Remove all previous placements of affected IDs before installing final placements. Validate and publish the resulting image atomically with the cursor. This permits a batch to reuse a vacated name without a transient collision. Moving a large directory changes its incoming entry alone. Descendants retain their IDs and parent links.

The edit marker is optional and subject to disclosure policy. A change does not carry the original commands, binary content or private typed replies. A client cannot advance its local cursor from a receipt alone. Providers MUST bound edit batches so the resulting change can be delivered atomically. For an external cut too large for one item, end affected streams explicitly, install the coherent image atomically and require snapshot fallback across the unavailable interval under GPE-008.

## 5. Concurrency and commands

This section and the editing workflow in §6 apply to Filesystem. ReadableFilesystem consumers may still cache verified bytes and maintain local views. They cannot infer an upstream publication path.

Apply requires exact revision equality. Commit accepts a compatible older base in the same epoch when all command dependencies hold. The following table specifies current-state predicates for the baseline. A provider MUST also enforce scope, authorization, valid names, quotas, integrity and the GPE-009.1 evidence and retry rules.

| Command | Required conditions and effect | Reply |
|---|---|---|
| CreateFile | Unused ID, live writable directory, free name and protected verified bytes. Create object and entry | Created(id) |
| CreateDirectory | Unused ID, live writable directory and free name. Create empty directory and entry | Created(id) |
| Move | Source maps to id, destination parent is writable, destination is absent and no cycle results. Change placement only | Moved(id) |
| SetContent | Live writable regular file with expected current ContentId. Verify and protect replacement. Preserve placement | ContentSet(replacement) |
| DeleteFile | Current entry maps to id and regular file has expected content. Remove entry and retire object | Deleted(id) |
| RemoveEmptyDirectory | Current entry maps to id and non-root directory has no children at serialization. Remove entry and retire object | Deleted(id) |

Move includes rename. An identical source and destination is a no-op after validating the source and permissions. SetContent with identical verified bytes is a no-op. A destination occupied by another object is never implicitly replaced. A deliberate replacement may atomically combine a guarded DeleteFile and Move. A cross-filesystem move requires a separate copy and guarded source deletion. This profile promises no cross-filesystem atomicity.

The contract compares current values. Restoring bytes A after an intervening B satisfies expected content A. A new object at the same path fails the FileId check. A name created and removed since the base is currently free. Applications requiring proof of no intervening change must use strict Apply against their original base or a separately specified stronger predicate.

### 5.1 Atomic execution

Evaluate commands in order against tentative state from the authoritative head H. Later commands can use a directory created earlier in the batch. Protect predicates through serialization, including empty names, empty directories, ancestry and access to both sides of a move. A moved file’s former path confers no write authority at its new location.

Reject any attempted reuse of an ID, including creation and retirement of the same new object in one batch in this baseline. Derive the final delta against H, comparing semantic rows before stamping. Preserve stamps on unchanged aspects. Stamp each changed aspect with H + 1 and advance the filesystem exactly once for a visible change. A net no-op returns H. Return exactly one reply per command in order. An error aborts the whole batch. No partial replies or partial metadata become visible.

Use the inherited EditError. A failed state predicate produces Conflict(current) where disclosure permits. Identity reuse produces IdentityCollision. InvalidCommand codes for this profile are 1 invalid name, 2 incompatible kind, 3 root operation, 4 cycle, 5 size mismatch 6 unsupported create-and-retire batch and 7 unprotected content. Report current access denial and limits using inherited cases. Missing content protection prevents publication. Use InvalidCommand code 7 for a definitive failure to secure the new bytes. If the commit outcome itself is unknown, require reconciliation. Never treat a lost reply as rejection.

Apply and Commit share one durable EditId journal. An identical authorized retry returns its original outcome before reevaluating any predicate. Changing method, base or commands under the same ID is conflicting reuse. Even a successful Commit needs duplicate protection after the public history is compacted. Preserve GPE-009.1 rejection evidence or its equivalent across checkpoints.

### 5.2 Which concurrent edits succeed?

| Same starting revision | Required behavior with Commit, assuming valid authority |
|---|---|
| Two different files receive new bytes | Both can succeed at consecutive global revisions |
| Two separate names created under one parent | Both can succeed |
| Two creators claim the same name | At most one succeeds while the name remains occupied |
| Rename and replace bytes of the same file | Both can succeed by stable ID |
| Two distinct replacements of the same original bytes | Second fails its content predicate |
| Delete versus replacement of original bytes | At most one succeeds |
| Child creation versus removal of its empty parent | The second operation fails. No orphan is possible |
| Move A below B and B below A | The second operation cannot create a cycle |

## 6. Immutable content and offline editing

A metadata snapshot is sufficient for browsing. It does not imply local possession of file bodies. Read the selected ContentId through a bound ContentStore. GPE-010 TreeSource permits verified range reads and reuse of unchanged subtrees. An unverified partial read alone cannot establish integrity against a root.

1. Persist the base revision, FileId, base ContentId, local working bytes or durable dirty extents and pending intent. Keep enough base material for any promised merge. Never substitute zeroes for unavailable remote ranges.
2. Compute the new canonical ContentId over complete logical bytes. A writer may reuse verified unaffected subtree digests. It needs the relevant original bytes to rebuild partially changed leaves. While offline, defer finalization if necessary and disclose incomplete local coverage.
3. Reconcile uncertain submissions first. Protect new local content against eviction. Transfer missing canonical nodes to an authorized destination or use a full Write. A successful Write alone has no permanent retention guarantee.
4. Obtain durable protection for all newly referenced bytes before metadata becomes visible. Use atomic storage integration or protect first and reconcile surplus pins afterwards. An expiring staging lease by itself is insufficient.
5. Freeze the submission and EditId durably. Send Commit with the original base and dependency values, or Apply for strict matching. Recover lost receipts as specified in GPE-009. Do not release pending protection on timeout.
6. Catch up from the confirmed GPE-008 cursor. Retire optimistic effects after verifying the decision and observation coverage. Reclaim obsolete content only after accounting for metadata history promises, open snapshots, other references, offline drafts and replicated durability obligations.

A filesystem guarantees the content of live files under its published durability policy. Replaying a historical metadata row does not by itself promise permanent historical byte retention. Providers must publish any additional retention window. A copy may allocate another FileId referencing existing content only after establishing authorization and protection for that reference.

### 6.1 Local policy and conflicts

| Local policy | Behavior |
|---|---|
| OnlineOnly | Cache permitted metadata. Fetch bytes as needed without a persistent offline promise |
| CacheOnAccess | Retain verified bytes opportunistically and permit eviction |
| KeepOffline | Fetch and pin the selected scope. Report current coverage, pending work and failures |

These are local policies. Report which revision and content are actually available. A pin request is not proof of completion. Pending changes and required merge bases override ordinary eviction. Honor revocation and local protection policy. Offline possession cannot confer future write authority.

On conflict preserve the pending bytes, fetch the remote version if authorized and compare base, remote and local. Use application-specific three-way merging where safe. Otherwise preserve both versions and expose the conflict. Creating a visible conflict copy requires an authorized CreateFile with a fresh ID and available name. A revised submission uses a fresh EditId after the former outcome is resolved. Never silently overwrite or discard a draft.

## 7. Optional open resources

Query the ReadableFilesystem endpoint for the following additional interface using Firefly runtime interface discovery. Providers may decline it. Handles are read-only snapshots in this baseline. The optional handle interface does not imply Filesystem. On writable providers all authoritative writes continue through Apply or Commit.

~~~text
resource OpenableFilesystem : ReadableFilesystem {
    OpenFile(@1 id: FileId) -> Result[OpenFileHandle, FileError]
    OpenDirectory(@1 id: FileId) -> Result[OpenDirectoryHandle, FileError]
}

struct OpenInfo {
    @1 filesystem: FilesystemId
    @2 revision: glow.observation.Revision
    @3 metadata: Metadata
}

resource OpenFileHandle {
    Info() -> Result[OpenInfo, FileError]
    Read(@1 offset: u64, @2 length: u64) -> Result[Reader[Bytes], FileError]
    Close()
}

resource OpenDirectoryHandle {
    Info() -> Result[OpenInfo, FileError]
    Entries() -> Result[Reader[Metadata], FileError]
    Close()
}
~~~

Opening captures metadata and the revision at one authorized cut. A file handle pins exactly the selected immutable bytes. Ranges follow GPE-010. A directory handle freezes the immediate listing at that cut. Repeated Entries calls return fresh readers over the same ordered rows. A directory handle pins listing metadata only. It grants no guaranteed future access to child bytes.

A later rename, replacement or deletion does not retarget a handle. If policy still allows access, an existing file reader can finish reading the old bytes after unlink. New lookup or open by the deleted ID fails. Revocation overrides snapshot access. Stop affected streams and release protection safely. A handle cannot resurrect a deleted object or authorize a write to its former name.

Publish bounded handle lifetimes, resource limits and cleanup policy. Close is idempotent and prevents new reads. In this profile close or expiry cancels active readers, then releases pins after in-flight access has stopped. A disconnected client cannot assume its handle survived. Reopen by stable identity and verify the resulting revision and content. Replica failover does not transfer handles. Dropping a Firefly reference does not close it. Deduplicate open retries within the binding guarantee and expire unreachable handles.

## 8. Worked synchronization trace

At E:150 the phone holds file F at /Photos/sea.jpg with bytes A. It edits the photograph offline into bytes B. A desktop holds an open file handle at E:150.

| Step | Authority | Phone |
|---|---|---|
| Laptop edits an unrelated document | E:151 | Confirmed E:150 |
| Laptop renames F to coast.jpg | E:152 | Draft still targets F |
| Phone protects B and submits SetContent(F, A, B) using base E:150 | E:153, coast.jpg now references B | Receipt recovered even if the first response was lost |
| Phone reads after E:150 | E:153 | Applies the document edit, rename and content change, or installs a replacement snapshot |
| Desktop reads its existing handle | E:153 | Desktop still sees A while authorized and within lifetime |

If another writer had replaced A with C before the phone committed, the phone’s expected-content test would fail. B remains available for reconciliation. The original metadata cursor stays meaningful irrespective of which device stores A, B or C.

## 9. Provider integration and conformance

A single writer can implement the baseline with transactional metadata and a local content store. GPE-007 replicas must preserve the filesystem identity, global history, retired IDs, edit outcomes, rejection evidence and promised content availability. A browsing cache has no implicit vote. A legacy adapter must detect out-of-band mutations and establish a coherent snapshot boundary. If continuity is lost, invalidate affected history and force recovery. Never fabricate uninterrupted revisions.

| Test | Required observation |
|---|---|
| Read-only export | Info, lookup, enumeration, Version and Read work without edit support |
| Read-only snapshot handles | OpenableFilesystem can be exposed while Filesystem remains unavailable |
| Writable export | Both views share identity, revision and identical read dispatch |
| Move a populated subtree | Descendants retain IDs. No recursive path rewrite in the replay |
| Delete and recreate the same name | Old IDs cannot access the replacement |
| Create a directory and child in one offline batch | One revision, two ordered replies, one complete change |
| Failure of final command | No partial state or premature release of staged data |
| Two concurrent opposite moves | No cycle in either serialization order |
| Interrupted metadata snapshot | Last complete image remains usable subject to policy |
| Lost receipt and observed change | No duplicate application or skipped intervening revision |
| Oversized content or unavailable partial base | No fabricated bytes or dangling committed references |
| Delete while open, then collect unused content | Old bytes remain protected until applicable pins expire |
| Revoke access to an open directory | No further unauthorized entries delivered |
| Provider lacks open-handle interfaces | Core filesystem and ContentStore operations remain usable |

Review choices include exact case-sensitive names, one parent, empty-directory removal, guarded replacement, current content equality, and bounded read-only handles. Hard links, symbolic links, recursive deletion, writable handles, byte-range locks, POSIX durability mapping, arbitrary attributes and filtered subtree synchronization require separate profiles. This proposal creates no new packet kind or mandatory Glow node service.

## 10. Draft 0.2 migration

Info, Stat, Lookup, ListDirectory and Content move from Filesystem to ReadableFilesystem without changing their signatures. The concrete declaring interface participates in Firefly dispatch. Regenerate descriptors, compact selectors and extended identities together. Retaining a MethodId alone cannot preserve a selector after this move. Version and Read remain declared by Versioned. Apply and Commit keep their existing declaring interfaces.

OpenableFilesystem now inherits ReadableFilesystem. A handle-capable client needing edits must query Filesystem separately. WritableFilesystem (GPE-011.1) and FilesystemMirror (GPE-011.2) retain their writable base. A read-only GPE-011.3 binding may accept the new base. These rules supersede broader assumptions in earlier drafts.

This is a prepublication revision. Implementations with published 0.1 identities MUST keep the old contracts distinct and issue fresh nominal IDs for incompatible replacements, with an explicit compatibility adapter where needed. Never reinterpret an existing wire identity. The interface change alone requires no data migration or new filesystem history epoch.
