# GPE-012: Application Packages and Execution Images

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft 0.1 for review · 20 December 2026 |
| Category | Distribution format, immutable filesystem projection and launch contract |
| Foundation | Firefly IDL and Binary Encoding, GPE-010 Content-Addressed Storage, GPE-011 draft 0.2 ReadableFilesystem |
| Related | GPE-004 Dynamic Resource Binding, GPE-005 Personal Computing Environments, GPE-006 Authorization, Glow Architecture supervised processes |

## 1. Decision

**A Glow package is an immutable directory tree with a regular file named glow.pkg at its root.** A provider exposes the tree through ReadableFilesystem. Its root directory record has a ContentId that identifies the exact release, including every executable, schema, asset and empty directory.

A package is the unit of distribution. A program is the unit of launch. An image is one implementation of a program. The environment chooses an authorized execution host. That host chooses an eligible image and runtime. A package can offer native, JavaScript, WebAssembly and JVM implementations without requiring every host to retrieve them all.

MUST, SHOULD and MAY express requirements, recommendations and permissions. This draft proposes format 1, its canonical bytes and a provider interface. Firefly nominal declaration and method IDs must be assigned and published before interoperable RPC deployment. The on-disk format below uses statically known types and needs no live schema service.

## 2. Identity and trust

| Identity | Scope |
|---|---|
| ApplicationId | Stable publisher-authorized application identity across releases |
| PackageRef | Exact release root ContentId, interpreted as a package directory |
| ProgramRef | Exact package plus program key |
| Image key | Implementation within one exact program |
| Image file ContentId | Exact entry file bytes. Other required files remain bound by the package root |
| FilesystemId and FileId | Stable identities within one immutable filesystem projection |
| Process and execution identities | Desired supervised instance and one running incarnation, respectively |

An application UUID is a claim requiring a trusted association with its publisher. Human-readable names and version strings are labels. Two builds with the same labels and different roots are distinct releases. A package root proves byte integrity when verified against an expected identity. It grants no publisher trust, execution permission, resource access or right to update a process.

Bind publisher attestations externally to the package format, application identity and full root ContentId under a trusted policy. A descriptor MUST NOT require its own enclosing root digest. Detached release attestations and storage locations can change independently of the tree. Before launch verify the expected application and exact root against an authorized source or explicit local development policy. Never select a release by untrusted name or version ordering alone.

~~~text
module glow.package

struct ApplicationId { @1 id: UUID }
struct PackageRef { @1 root: glow.content.ContentId }
struct ProgramRef {
    @1 packageRef: PackageRef
    @2 program: String
}

resource PackageFilesystem : glow.filesystem.ReadableFilesystem {
    Package() -> PackageRef
}
~~~

PackageFilesystem adds identification to the existing readable interface. An ordinary ReadableFilesystem plus a separately verified PackageRef is also usable when the projection can be checked against the root. Package() supplies a claim. A client must verify it independently before executing code.

## 3. Directory records and package identity

Each directory is a separate immutable GPE-010 object containing a canonical DirectoryRecord. A file entry identifies its exact raw bytes and logical size. A directory entry identifies the child record. Directory metadata objects belong to the content graph and do not appear as extra files in listings.

~~~text
variant PackageEntry {
    @1 File(glow.filesystem.FileData)
    @2 Directory(glow.content.ContentId)
}

struct DirectoryRecord {
    @1 magic: Array[u8, 4]
    @2 format: u8
    @3 entries: Map[String, PackageEntry]
}
~~~

Directory magic is ASCII GDIR and format is 1. FileData contains content followed by size as defined in GPE-011. Use GPE-010 profile 1 throughout this format. Compute the package by the following procedure.

1. Compute each regular file’s ContentId from its exact bytes. Include glow.pkg as an ordinary file.
2. Starting at the leaves, encode each directory as a complete Firefly E(DirectoryRecord). Compute its ContentId over those encoded bytes using GPE-010, including the canonical tree for records larger than one leaf.
3. Use the root record’s ContentId as PackageRef.root. There is no additional digest over an archive, presentation filesystem or descriptor.

Use Firefly Binary Encoding’s canonical writer rules. The outer struct length is present. Fixed-width integers are little-endian. UUID octets retain published order. Map and Set order compares complete encoded keys, including length prefixes. Each variant payload uses frame(B(payload)). For a File arm the payload body is E(ContentId) followed by the eight-byte size. For a Directory arm it is the 33-byte ContentId body. Reject duplicate keys, overlong integers, unknown format-1 fields or arms, missing slots, noncanonical order and trailing data. A decoder can check canonicality by validating and re-encoding the exact format-1 schema.

Changing a file changes its ancestors up to the root. Equal files and equal directory records may share content. Equal directories mounted at two different paths remain distinct filesystem objects. Host timestamps, ownership, inode numbers, extended attributes, compression, physical ordering, provider addresses and local permissions do not enter the identity.

### 3.1 Paths and limits

Use GPE-011 component rules. Each component is 1–255 UTF-8 bytes, compared case-sensitively without normalization. Exclude slash, NUL, dot and dot-dot components. Descriptor paths are nonempty root-relative strings separated by slash. Reject leading or trailing slashes, empty components and traversal. The notation /glow.pkg in prose denotes the root entry. Its descriptor path is glow.pkg.

Only directories and regular files are supported. Reject symbolic links, special files and external path references. Do not follow host links during packing or materialization. A host that cannot faithfully represent distinct names must use an isolated virtual mapping or decline the candidate. Never reinterpret a backslash, drive prefix, reserved name or encoded string as an escape into the host.

Proposed limits are 128 components per path, 4,096 encoded path bytes, 1 MiB for glow.pkg and 16 MiB per directory record. Bound total traversal, expanded path count, canonical tree work, duplicate expansion, downloaded bytes and executable unpacking separately. Reject cycles on the active traversal path. Shared subtrees elsewhere are valid. A resource limit failure must not turn a partial directory into a complete one.

## 4. Root descriptor

The root contains exactly one entry named glow.pkg, a regular file encoded as complete E(PackageDescriptor). Its magic is ASCII GAPP and format is 1. The schema below continues module glow.package.

~~~text
struct Binding {
    @1 interfaceType: TypeId
    @2 required: bool
    @3 multiple: bool
}

struct Provision {
    @1 interfaceType: TypeId
    @2 requiredForReadiness: bool
}

struct ExecutionImage {
    @1 runtime: String
    @2 file: String
    @3 entry: String
    @4 requires: Map[String, String]
    @5 prefers: Map[String, String]
    @6 bindings: Map[String, Binding]
    @7 startup: Set[String]
}

struct Program {
    @1 bindings: Map[String, Binding]
    @2 provides: Map[String, Provision]
    @3 startup: Set[String]
    @4 images: Map[String, ExecutionImage]
}

struct PackageDescriptor {
    @1 magic: Array[u8, 4]
    @2 format: u8
    @3 application: ApplicationId
    @4 version: String
    @5 displayName: String
    @6 assets: Map[String, String]
    @7 schemas: Map[String, String]
    @8 programs: Map[String, Program]
    @9 defaultProgram: Optional[String]
}
~~~

Program, image, binding, provision, asset and schema keys are case-sensitive identifiers of 1–128 ASCII characters from letters, digits, dot, underscore and hyphen. The first character must be a letter. Runtime profile identifiers and requirement keys use the same syntax. Version and displayName are nonempty UTF-8 labels. Runtime entry is a runtime-defined symbol or empty for that profile’s default. It is never a shell command. Runtime profiles define permitted keys and exact value grammars.

Assets and schemas map logical names to package file paths. Assets can include icons, data, models and localization. Schema files may contain Firefly IDL source or portable descriptors under an explicitly recognized schema profile. Schema map keys alone establish no type identity. A runtime relying on a bundled schema must validate it against trusted declarations, exact referenced TypeIds and compatibility requirements. Arbitrary package files need not appear in either map.

Every program must have at least one image. A zero-program package distributes data or definitions only and must omit a default by encoding None. Some(defaultProgram) must name a declared program. A launch without a program uses the declared default. If none exists, require explicit selection. Do not pick the first map entry.

All referenced paths must resolve to regular files in this tree. Program and image startup sets list files required before entry. The selected image file and descriptor are always implicit. Directory entries cannot stand for unspecified recursive dependencies. A runtime that loads libraries or modules during initialization must declare or deterministically resolve the required files within the verified tree. Assets outside the startup set can be loaded on demand, subject to availability.

Format 1 has a fixed schema. Security-relevant constraints may not disappear through generic record suffix skipping. Incompatible descriptor or directory semantics require a new format and defined recognition rules. A host may inspect unsupported content as data without launching it.

## 5. Resource contract and dynamic behavior

Bindings name logical slots. Each interfaceType must be a validated concrete Firefly resource TypeId. A single slot accepts at most one compatible binding. A multiple slot accepts a collection. A required slot needs at least one effective authorized binding to launch. Optional slots may remain unbound. Image bindings add implementation-specific slots and cannot shadow program slots. Reject collisions.

GPE-004 supplies the actual resource selections, user preferences and binding authority. Neither live resource addresses nor credentials belong in the immutable descriptor. A package declaration requests access. It cannot grant it. Applications can discover additional requirements and resources while running, subject to the same authorization and application-aware rebinding rules. A program with empty maps still supports dynamic behavior.

Provisions describe the resources the program can offer. A requiredForReadiness provision must be registered with a compatible interface before the execution is declared ready. A conditional provision may be absent. Resource addresses are allocated by the executing node under ordinary lifecycle rules. A declaration alone never produces a live registry entry. Inspection must not execute package code.

All images of a program MUST implement its mandatory public behavior. They must preserve the program’s binding meanings and support the state they are selected to open. Incompatible implementations need distinct program keys or explicit state compatibility rules. If compatibility cannot be established, pin the previous eligible implementation or fail safely. Never perform an implicit destructive state migration while trying a fallback.

## 6. Immutable ReadableFilesystem projection

Expose one root and one authorized complete namespace under GPE-011 draft 0.2. A package provider MUST NOT advertise mutation for the immutable projection. No path, including a configuration file, is writable. Bind application state, caches, scratch space and documents separately. A separately authorized write to a content store cannot alter the package.

A provider persists stable projection identifiers or derives them reproducibly within its authority. One projection binds exactly one root for its lifetime. Separate providers may allocate different FilesystemIds for the same package root. Use PackageRef for release equality. FileIds are stable within the projection and distinct per path. Never expose a mutable latest-release alias as a fixed package reference.

Publish the complete image at revision one in a stable projection epoch. Info, Version and metadata stamps agree. A GPE-008 read from None supplies that snapshot. Reading after revision one in the same epoch is already caught up. A following reader can remain open without further changes. A new release creates another immutable projection. Preserve valid old references while their retention obligations apply.

ListDirectory uses GPE-011 unsigned UTF-8 name order. Canonical directory record maps use Firefly encoded-key order. The two orders can differ and must not be interchanged. A GPE-008 snapshot requires complete metadata coverage. Streaming an early listing or verifying selected paths need not fetch all payload bytes. If a lazy provider cannot resolve a required directory record, report unavailability rather than inventing an empty subtree.

## 7. Image selection and launch

A launch targets one exact ProgramRef on an authorized node. The same package may be available on several nodes. Choosing the host belongs to the environment or an authorized scheduler. Runtime selection on the chosen host follows these stages.

1. Resolve the authorized package root. Verify the root record, glow.pkg and the program key. Check trust and local launch policy without running package-supplied code.
2. Enumerate permitted runtimes and evaluate every candidate’s mandatory constraints. Reject unknown runtime profiles, unsupported required keys, incompatible ABI, missing mandatory features, unacceptable isolation or incompatible state. An unsupported **alternative** does not prevent selection of another eligible image.
3. Evaluate the feasibility of required program and image bindings. Avoid acquiring exclusive devices merely to score candidates. Distinguish an unavailable runtime, an unsatisfied binding and a denied permission.
4. Rank eligible candidates using host policy. Examples include measured startup cost, performance, memory, energy, cache availability, network transfer and declared preferences. Unknown preference keys may be ignored. Use a stable image-key tie-breaker within an otherwise equal policy. There is no universal native-first rule.
5. Verify the selected paths and startup closure. Resolve the effective authorized bindings, prepare isolation and recheck constraints before execution. Release temporary reservations on failure.
6. Start the selected image through its runtime. Record the exact package root, program key, image key, entry file ContentId, runtime and execution identity. Confirm readiness against mandatory provisions.

Fallback before program execution may select another eligible image under the same authorization. Never relax isolation, substitute an unapproved release or automatically run a second image after the first may have produced effects. Reconcile uncertain launch outcomes under process supervision. A failed Screen attachment is independent of launch success.

### 7.1 Illustrative multi-image program

A photo editor declares a required documents binding to ReadableFilesystem, an optional camera and a required editor Screen. A converter program in the same package can run without a screen.

| Image key | Example runtime | Package path | Example requirements |
|---|---|---|---|
| linux-x64 | glow.native | images/linux-x64/editor | Linux, x86-64, compatible ABI and loader |
| linux-arm | glow.native | images/linux-arm/editor | Linux, AArch64, compatible ABI and loader |
| browser | glow.javascript | images/browser/main.mjs | Worker profile and required host APIs |
| portable | glow.wasm | images/portable/editor.wasm | Compatible module, imports and host ABI |
| jvm | glow.jvm | images/jvm/editor.jar | Supported class format and runtime entry convention |

The runtime names are illustrative pending GPE-012.1. A filename extension establishes no compatibility. A host can support one runtime or several. Native permission bits are outside the tree. A runtime may grant execution only to approved verified targets in a controlled environment. A general read-only FUSE mount can remain non-executable.

## 8. Selective distribution and integrity

To authenticate a file, verify the expected root directory bytes, then every directory record along the requested path. Check component names, kinds, child IDs and sizes. Verify file bytes against the resulting GPE-010 identity. An untrusted filesystem’s Stat or Lookup result alone is insufficient. A provider can implement these checks internally under a trusted binding.

A publisher MUST validate the complete graph, descriptor and all image references before release. A consumer MAY verify lazily. At launch it must validate the descriptor structure, selected contract and actual startup closure. It MUST NOT claim complete package validation for unvisited parts. Reject contradictory metadata, invalid selected paths or missing verified startup files. Lazy reads must report failure independently. Verify executable bytes before use and prevent substitution between verification and loading. Resolve dynamic imports, interpreter paths and native dependencies under the runtime’s explicit isolation policy.

Support these distinct retention scopes:

- **Descriptor cached.** The root and descriptor are available for inspection.
- **Program ready offline for a selected image.** Its verified startup closure, required runtime and required offline bindings are available. Later optional resources may still need connectivity.
- **Complete package pinned.** Every directory record and file body reachable from the root is retained. External runtimes, user data and resource access remain separate obligations.

An archive, network transfer or cache may carry any verified subset. Packaging or transport order never changes the root. A complete offline bundle must include the root and every reachable object. No new archive format is required here.

## 9. Lifecycle and supervision

An environment may retain an ApplicationId for user preferences and a PackageRef for reproducibility. Resolve mutable channels to exact approved roots before committing desired process definitions. Desired state records the program, allowed image policy, bindings, configuration and restart policy. Observed state records the actual runtime and image. Restart may re-evaluate eligible images within the pinned release if policy and persistent state compatibility permit it.

Installation, pinning and launch are independent. An authorized transient launch may require no persistent installation. An update creates a new root. Switching the active release is an explicit policy decision. Protect running images and lazily loaded dependencies for the required lifetime. Rollback must account for persistent state compatibility. Removing an installation must not revoke unrelated content pins or silently erase user state.

## 10. Reproducible format vector

This structural fixture tests encoding and selection paths. It makes no claim that its example images implement equivalent executable behavior. Application UUID bytes are 00 through 0f in ascending order. Version is 1, displayName is Demo and main is the sole and default program. Assets, schemas, all binding and provision maps, startup sets, requirements, preferences and runtime entry strings are empty.

The root contains glow.pkg and a directory bin. The js image uses glow.javascript and bin/main.mjs. Its bytes are ASCII `export default 42;` followed by one LF. The wasm image uses glow.wasm and bin/main.wasm, with bytes 00 61 73 6d 01 00 00 00 hex. Each identifier below is the 33-byte profile-plus-digest body, without the Firefly length prefix.

| Object | Encoded bytes | ContentId body in hex |
|---|---:|---|
| bin/main.mjs | 19 | `01e8ec6e6ab92698321f76af57681fe902289e5651eee371127f144fd00ea55abf` |
| bin/main.wasm | 8 | `0139ead7df23c7f961f565e118010217c5ec92d2e90bb6f72eace8b6cdb4bd01fd` |
| glow.pkg | 121 | `01f3ea1fe948bada2017b99f2d098e493b0dcef41a8f4154b16ed2a766c9f6cdf7` |
| bin directory | 114 | `01c375c9d68b0b8dba2d6b59c74b4b2611f642740899a587649dbf1c9b64ce2d13` |
| root directory | 99 | `01408ff875a94cc65b9efd4fdea3f868f340204ddafc879f7fbe8a4cae8392887d` |

Complete descriptor bytes in hexadecimal, wrapped for display

~~~text
78 47 41 50 50 01 00 01 02 03 04 05 06 07 08 09
0a 0b 0c 0d 0e 0f 01 31 04 44 65 6d 6f 00 00 01
04 6d 61 69 6e 4d 00 00 00 02 02 6a 73 22 0f 67
6c 6f 77 2e 6a 61 76 61 73 63 72 69 70 74 0c 62
69 6e 2f 6d 61 69 6e 2e 6d 6a 73 00 00 00 00 00
04 77 61 73 6d 1d 09 67 6c 6f 77 2e 77 61 73 6d
0d 62 69 6e 2f 6d 61 69 6e 2e 77 61 73 6d 00 00
00 00 00 01 04 6d 61 69 6e
~~~

The final row is the PackageRef root. A browser choosing js can verify the root, descriptor, bin record and main.mjs without retrieving main.wasm. Their combined object payload is 353 bytes. Changing only main.wasm changes the bin record and package root. The descriptor and JavaScript file remain reusable.

## 11. Conformance and remaining work

| Case | Expected outcome |
|---|---|
| Different insertion order or host permissions for the same logical tree | Same package root |
| Added empty directory or changed unused image | Different root |
| Shared directory record at two paths | Distinct projected FileIds and shared immutable storage |
| Invalid path, duplicate map key, symlink or unknown format | Reject affected package before execution |
| Missing default with multiple programs | Require explicit program selection |
| Unknown required feature on one candidate | Exclude that image. Continue evaluating other candidates |
| Missing required binding | No launch without satisfying the requirement |
| Launch with optional binding absent | Permit authorized GPE-004 discovery later |
| Cached executable replaced after verification | Prevent use of the substituted bytes |
| Release signature or publisher binding fails | Refuse execution under trusted release policy |
| Startup outcome uncertain | No automatic duplicate execution |
| Local projection unavailable during a full listing | Report failure without truncating the namespace |

Review decisions include the glow.pkg name, canonical directory format, limits, exact-root references and named programs. Runtime contracts and compatibility evaluation belong to GPE-012.1. Publisher identity, attestations, installation and update policy belong to GPE-012.2. Process supervision and placement belong to GPE-013 and its extensions.
