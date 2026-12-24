# GPE-010: Content-Addressed Storage

| Field | Value |
|---|---|
| Project | Glow |
| Status | Draft 0.1 for review · 19 December 2026 |
| Category | Value identity, canonical content tree and storage provider contract |
| Foundation | Firefly IDL and Type System, Firefly Binary Encoding, GPE-001 Typed Streams |
| Related | GPE-004 Dynamic Resource Binding, GPE-006 Authorization, GPE-007 Replicated Resources, GPE-008 Versioned Resources, GPE-009 Editable Resources |

## 1. Decision

**The same logical byte sequence MUST produce the same ContentId in every conforming store.** A ContentId is the complete, persistent representation of a reference to immutable data. It carries no address, provider, path, owner, media type, access grant or retention promise. ContentStore is the addressable Firefly resource. Individual objects require no resource registration.

The canonical tree specifies how to compute and verify identity. Providers MAY store a flat file, encrypted extents, compressed objects, database pages, sparse regions or a different internal tree. They MUST present the same logical bytes and reproduce the canonical tree on demand if they offer tree exchange. A local copy can be relocated or re-encoded without updating any reference.

Example: a phone imports a photo through irregular network reads. A desktop imports the same bytes from a memory-mapped file. They compute the same ID. Changing a filename preserves that ID. Rewriting metadata embedded in the photo changes the input bytes.

MUST, SHOULD and MAY express requirements, recommendations and permissions. This draft proposes a single identity profile. Its parameters are fixed for interoperability within the draft and remain subject to review before publication.

## 2. ContentId

~~~text
module glow.content

@id(0x45ee129e8faa45958ae2e0f9a80403e8)
struct ContentId {
    @1 profile: u8
    @2 digest: Array[u8, 32]
}
~~~

Profile 1 is the tree in §3. Its numeric value is 01 hex. Zero is reserved. The profile selects the complete identity algorithm, including tree construction. A provider MUST NOT select parameters per object. Unknown profiles may be stored and forwarded as opaque IDs but cannot be verified or treated as profile 1. Introducing another identity profile requires explicit versioning and migration rules.

The proposed nominal declaration ID above is independent of every content digest. No Firefly built-in tag is needed. ContentId is a Value and Storable. This proposal registers the fixed declaration as a Key with exact equality on profile and digest. Its layout is frozen. Reject additional or missing body bytes in this key profile. Map and Set order follows Firefly’s unsigned lexicographic order over complete encoded keys.

| Representation | Encoding |
|---|---|
| Digest | 32 SHA-256 output octets in standard digest order |
| Bounded Firefly body | One profile byte followed by the digest, 33 bytes |
| Complete Firefly value | 21 hex, then the 33-byte body. The prefix is VarUInt(33) |
| Canonical display | Lowercase glow:content:1: followed by exactly 64 lowercase hexadecimal digits for profile 1 |

The textual form identifies data and supplies no retrieval route. The content length is available from the provider. It is committed by the digest but cannot be decoded from it. Keep an expected length alongside the ID when useful and verify it against the root. The empty byte sequence has an ordinary, valid identity. Absence uses Optional[ContentId].

## 3. Canonical tree, profile 1

### 3.1 Input and parameters

Hash exactly the logical bytes in increasing offset order. No text conversion, Unicode normalization, compression, envelope, timestamp or filesystem metadata is added. Sparse holes read as zero bytes. If an application wants ciphertext to have its own identity, the ciphertext itself is the logical input.

| Parameter | Value |
|---|---|
| Logical size N | 0 through 2⁶⁴−1 bytes |
| Leaf capacity B | 1,048,576 bytes, exactly 1 MiB |
| Maximum children F | 256 |
| Digest | SHA-256, 32 raw bytes |
| Domain prefix P | ASCII Glow/Content/v1 followed by exactly one zero octet |
| P in hex | 47 6c 6f 77 2f 43 6f 6e 74 65 6e 74 2f 76 31 00 |
| Capacity at height h | B × 256ʰ logical bytes |
| Root height H | Smallest nonnegative h with N ≤ capacity(h) |

The maximum root height is 6. Compute capacities in wide arithmetic or saturate comparisons safely. In particular capacity(6) exceeds u64. Validate offset and length using subtraction before addition. Use exact integer arithmetic even in browser implementations.

### 3.2 Node digest

For a node of height h covering n logical bytes, use the following preimage. Concatenation is denoted by ||.

~~~text
Digest(h, n, payload) =
    SHA-256(P || u8(h) || little_endian_u64(n) || payload)
~~~

A leaf has h = 0 and its payload is exactly its n logical bytes. An internal node has h > 0 and its payload is the ordered concatenation of the raw 32-byte child digests. The profile, Firefly framing, lengths of encoded lists, offsets and child metadata are absent from this payload. The child count and individual logical lengths follow from h and n. This fixed preimage is independent of ordinary Firefly schema evolution.

The root digest goes directly into ContentId(1, digest). There is no final wrapping hash. Empty content consists of one height-zero node with n = 0 and an empty payload. Never append an empty leaf to a nonempty exact multiple of B.

### 3.3 Construction

1. Choose H from N. Start at offset zero, height H, length N.
2. At height zero, digest the exact byte range.
3. Otherwise set w = capacity(h − 1). Divide the range from the left into k = 1 + floor((n − 1) / w) consecutive child ranges. All except the final child have length w. The final length is n − (k − 1) × w.
4. Recursively digest every child at **exactly h − 1**, including a short rightmost child. Hash the resulting sequence using §3.2.

Equivalent bottom-up construction hashes consecutive leaves and repeatedly groups adjacent nodes in sets of 256 from the left. When a level has more than one node, wrap the final group even if it has only one child. Stop when exactly one node remains. Never duplicate a child for padding or collapse an internal single-child group.

| Logical length | Required shape |
|---|---|
| 0 through B | Single leaf |
| B + 1 | Height 1 with leaf lengths B and 1 |
| 256 × B | Height 1 with 256 complete leaves |
| 256 × B + 1 | Height 2 with two height-1 children. The second wraps a single one-byte leaf |
| 1 GiB | Height 2 with four height-1 nodes, each covering 256 leaves |

A streaming implementation may retain one partial leaf and pending digest groups. Preserve enough state at end of input to select the minimal root. A storage provider’s block boundaries, sparse allocation and Reader item boundaries have no effect on the tree.

### 3.4 Subtrees and logical objects

Internal nodes are identified during transfer by their height, logical length and digest. These are verification data within a root. A short right-hand subtree can have greater height than the minimal root for its own bytes. It MUST NOT be presented as the standalone ContentId of those bytes without applying the minimal-root rule. Application references always use ContentId.

## 4. Storage interfaces

The following Firefly declarations describe the proposed provider surface in module glow.content. Method and interface IDs remain to be published. Numeric limits and access policy are binding parameters.

~~~text
enum ContentError {
    Unavailable = 1
    UnsupportedProfile = 2
    InvalidRange = 3
    InvalidContent = 4
    LimitExceeded = 5
    AccessDenied = 6
}

resource ContentStore {
    Size(@1 id: ContentId) -> Result[u64, ContentError]

    Missing(@1 ids: List[ContentId])
        -> Result[List[ContentId], ContentError]

    Read(@1 id: ContentId, @2 offset: u64, @3 length: u64)
        -> Result[Reader[Bytes], ContentError]

    Write(@1 id: ContentId, @2 size: u64, @3 data: Reader[Bytes])
        -> Result[Unit, ContentError]
}
~~~

- **Size** returns logical length. Treat the response as a claim until verified by the root or trusted under the chosen binding.
- **Missing** operates on complete logical objects, returns distinct missing IDs in first-occurrence order and accepts only authorized, bounded batches. It gives a point-in-time hint. It neither reserves data nor establishes retention. Deny a query that would reveal unauthorized presence.
- **Read** returns exactly the half-open interval [offset, offset + length). Require offset ≤ N and length ≤ N − offset. Zero length is valid through EOF. Emit nonempty Bytes items followed by clean FIN. An empty read emits no items. A short, excessive or failed stream cannot satisfy the request.
- **Write** consumes the transferred reader in order. The caller retains its paired writer. Require exactly size bytes, clean FIN and a matching recomputed ContentId before publication. The provider may drain concurrently with the caller producing bytes. The caller must not wait for the final receipt before producing data. Cancel or release unused endpoints on every exit path.

A successful Write makes the complete object readable under the agreed access and availability policy. An identical authorized write may reuse verified storage. A failed write cannot replace or damage an existing verified object. Retry a failed stream with a fresh endpoint. Never reuse a consumed endpoint. Providers MUST support GPE-001 backpressure and Firefly’s transfer ownership rules or decline the operation.

Full reads can be verified incrementally by recomputing the canonical root. A bare partial Read supplies bytes only. Integrity against the root requires an already verified local tree, the tree exchange below or a full verified read. A consumer requiring independent range verification MUST reject an unverifiable result.

## 5. Optional verified tree exchange

A provider MAY expose this additional interface for verified range reads and efficient synchronization. An endpoint claiming this profile must reproduce canonical nodes even when its physical format differs.

~~~text
resource TreeSource : ContentStore {
    Node(
        @1 root: ContentId,
        @2 height: u8,
        @3 index: u64
    ) -> Result[Reader[Bytes], ContentError]
}
~~~

Index is zero-based among nodes of the requested height, from left to right across the whole object. Given N, the root is (H, 0). For N > 0 require height ≤ H and index ≤ floor((N − 1) / capacity(height)). Empty content permits only (0, 0). Compute each node’s offset and length from its index and capacity. Children of index i occupy consecutive indices beginning at 256 × i at the next lower height.

Node returns exactly the payload from §3.2, split across nonempty stream items and terminated by clean FIN. The empty leaf produces only FIN. An internal payload contains 32 × k bytes, at most 8,192. An entire leaf is at most 1 MiB. No new application-visible object identity or public digest lookup operation is introduced. Authorize every request against the logical root.

### 5.1 Verifying a range

1. Obtain the expected root ID from an authorized application context. Obtain N and derive H. Validate the range. If size itself needs proof, verify the root even for an empty read.
2. Fetch the root payload. Check its exact derived length and digest against the expected root. If H is zero this requires the entire leaf.
3. For each child intersecting the request, use its parent’s verified digest slot as the expected digest. Fetch and verify the child payload with its exact height and logical length. Do not fetch unrelated sibling subtrees.
4. For each verified leaf return only its intersection with the requested interval, in order. A strict reader MUST verify a leaf and its path before releasing any bytes from it. Failure after a verified prefix still fails completion.

The baseline trades partial-read amplification for simple proofs. Reading one byte from a cold full leaf requires up to 1 MiB of leaf data plus the ancestor payloads. Cache verified nodes where authorized. A change to a digest, length, order or child count invalidates the proof. A failed source may be replaced by another authorized provider for the same root.

### 5.2 Delta transfer

A receiver walks the new tree top-down and checks verified local inventory at each node. A matching complete subtree can be reused without fetching descendants. Possession of an internal digest list alone does not establish that its leaves are present. Fetch missing payloads, validate them against authenticated parents and publish the root only when the entire required closure is available.

This is a receiver-driven pull algorithm. A phone may expose a temporary authorized TreeSource from its local cache while the destination imports the new root. A deployment that cannot provide a reverse path can fall back to Write. Push-side inventory negotiation and batched node transfers are future optimizations. Missing alone cannot perform subtree synchronization.

For a 1 GiB object with one changed full leaf and unchanged length, a receiver holding the previous tree needs the new 128-byte root payload, one 8,192-byte internal payload and one 1,048,576-byte leaf. Total canonical payload is **1,056,896 bytes** before transport overhead. An insertion near the beginning can shift every later boundary. The canonical layout does not promise small deltas for arbitrary insertions. Providers may use other local or negotiated transfer techniques while verifying the same root.

## 6. Availability, authorization and retention

| Question | Authority |
|---|---|
| Which bytes? | ContentId under the selected canonical profile |
| Where can they be read now? | Authorized store bindings and current availability |
| Who may retrieve them? | Provider policy and GPE-006 authorization |
| How long are they protected? | Explicit retention agreement with the storing provider |

GPE-004 may bind a client to several stores or a resolver. A resolver can prefer local cache, then reachable authorized peers. Verify every untrusted result against the expected identity. A store claiming an object exists may go offline before the next request. No global locator, mandatory registry entry, network-wide query or per-content IPv6 address is required.

A digest can reveal equality and enable guesses about predictable data. Authenticate and authorize size, inventory, upload, read, node exchange and retention independently. A public ContentId is never a bearer capability. Restrict deduplication and cache reuse to permitted security domains. Do not expose another user’s holdings through inventory results, existence-specific errors or accounting. Revocation does not erase previously disclosed bytes.

Providers MUST bound in-flight objects, staging time, memory, retained bytes, concurrent readers and inventory requests. Pin active transfers or fail explicitly. Delete abandoned staging only after its reservations expire. Garbage collection must preserve every reachable node needed by retained roots, active reads, snapshots and pending local edits. Shared nodes remain protected while any such dependency exists.

## 7. Publishing content from editable resources

A durable consumer such as a filesystem needs a store with a retention agreement beyond the base Write operation. This draft defines the required ordering. Lease formats and a cross-provider reservation API remain separate work.

1. Produce the immutable object locally and persist its ID with the offline intent. Protect pending bytes and any base version required for reconciliation.
2. Transfer missing data. Verify complete availability at the destination and obtain durable protection for the whole root before referencing it in authoritative metadata.
3. Commit the GPE-009 edit conditionally against the expected revision. Bind retention to the committed reference in the same transaction or establish durable protection first and reconcile surplus pins afterwards. An expiring upload lease alone cannot back a permanent reference.
4. Publish the GPE-008 change only after commit. If the receipt is lost, resolve the original EditId before releasing protection. On rejection reclaim surplus protection only after confirming that no committed or uncertain operation still depends on it.
5. Release prior roots when all version history, offline reconciliation and replication obligations permit. A metadata replica must meet the declared content availability policy before advertising corresponding durability.

A copy can reuse the same ContentId. An edit creates a new logical byte sequence and atomically replaces the application’s reference. Restoring an old version can reuse its previous ID if its bytes remain available. GPE-007 may coordinate application metadata and retention decisions. Copying verified immutable data alone grants no voting membership or write authority.

## 8. Interoperability vectors

Each digest below is the complete root digest in hexadecimal. Prepend the profile byte 01 for the bounded ID body. The input named periodic is generated by byte[i] = i mod 251, starting at offset zero and continuing across all leaf boundaries. ASCII abc contains exactly 61 62 63 hex.

| Input | Bytes | Root height | Root digest |
|---|---:|---:|---|
| empty | 0 | 0 | `bd6ce8387e780a2fe7af4bac831d7c30079f08d642c11dc7a70e4e6f7e8ffee2` |
| ASCII abc | 3 | 0 | `126257285eb994efd85b97421462dec18775fbf4f1c6e5c74173bfc8cdc6d0ae` |
| periodic | 1048575 | 0 | `83662a1a02454fc2e07a8cf7f3212db0773d26fe713c127bee43921e5a2ff150` |
| periodic | 1048576 | 0 | `747adc5d1f6ede4159262e35bbadcbb059d7d0cf8c60e38bfc6ecf149570fba5` |
| periodic | 1048577 | 1 | `7c434c2664b00b9ec4c165de527f8319ce5fa2d4066b4644003bd60bb9290daf` |
| periodic | 2097169 | 1 | `029640f6aa5ec9bf67690a93127b7a5299956b62a7f2e7fab50fc47dd43c1a8b` |
| periodic | 268435456 | 1 | `f53d4976c1a60a1ec6184ca1d3cd522aeac68679dfbcd74cf9228449f5ffc8ce` |
| periodic | 268435457 | 2 | `0059be5e3d6c6eb3b8ca023ac3d527ebf11b2bb60cbd4aae6153afdfeb6076a1` |

The following hexadecimal octets form the complete digest preimage for ASCII abc.

~~~text
47 6c 6f 77 2f 43 6f 6e 74 65 6e 74 2f 76 31 00
00 03 00 00 00 00 00 00 00 61 62 63
~~~

### Required conformance cases

| Case | Expected behavior |
|---|---|
| Same bytes via one input, irregular Reader items, sparse or repacked storage | Same profile and digest |
| Exact leaf and fanout boundaries | No extra empty node or unnecessary parent |
| First byte beyond 256 MiB | Preserve the unary right-hand internal node |
| Seek across leaf and parent boundaries | Verify all intersecting paths and return the exact requested bytes |
| Truncated or excessive node payload, wrong length, reordered or corrupt child | Reject verification |
| Partial upload, mismatched digest or failed FIN | No new complete root published |
| Store disappears during retrieval | Resume verified work from another authorized store or report unavailable |
| Unauthorized inventory or subtree request | No disclosure of private object presence or bytes |
| Collection during transfer or uncertain metadata commit | Protected closure remains recoverable |
| Unknown profile | Preserve opaque identity where allowed and reject unsupported verification |

## 9. Review boundary

This proposal fixes one reproducible identity for logical bytes within profile 1. The proposed nominal ID, profile number, SHA-256 construction, 1 MiB leaves, fanout 256 and provider surface require review before interoperable deployment. Changes to hashing parameters after publication require a distinct profile. Content discovery policies, alternative proof encodings, batch upload negotiation, durable lease APIs and filesystem commands can evolve independently of this identity.
