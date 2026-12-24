# Firefly IDL and Type System

**Draft 0.1 · Language, type identity and method dispatch**

| Scope | Definition |
|---|---|
| Audience | Interface authors, compiler implementers, runtime and binding authors |
| Included | Declarations, type checking, references, endpoints, inheritance, generic invocation, evolution, canonical TypeId bytes and dispatch |
| Companion work | Firefly binary value encoding, RPC framing, stream attachment and authorization protocols |
| Glow context | Glow Architecture Specification and GPE-001 through GPE-007 |

## 1. Design and status

Firefly describes typed contracts between independently implemented resources. A compiler can resolve a statically typed call from the published declarations alone. A dynamic shell can construct the same call from verified runtime descriptors.

The language decisions carried into this draft are nominal typing, implicit reference semantics for resources, distinct Reader and Writer endpoints, colon syntax for multiple resource inheritance, runtime interface queries, explicit IDs assigned by tooling, and recursive TypeIds. Generic resource arguments specialize dispatch. Generic method arguments travel with each invocation.

This draft proposes precise conventions where implementation requires agreement, including ID widths, literal syntax, selector derivation, decoding limits and evolution rules. They remain open for review. MUST, SHOULD and MAY express requirements within draft 0.1. The test vectors pin this draft only.

The sections on TypeId and dispatch define bytes independently of ordinary value encoding. No choice of struct layout, string length encoding, resource address representation, RPC packet header, authentication format or transport is implied.

## 2. A complete source example

This module uses published IDs. The last two methods in this example are generic. Both methods have a single dispatch selector each, across all choices of T.

~~~text
module glow.storage

@id(0x00112233445566778899aabbccddeeff)
resource Log[T: Storable] {
    @id(0xfedcba98765432100123456789abcdef)
    Append(@1 value: T)

    @id(0x21212121212121212121212121212121)
    First() -> u64

    @id(0x22222222222222222222222222222222)
    Follow(@1 offset: u64) -> Reader[T]
}

@id(0x102132435465768798a9bacbdcedfe0f)
resource LogFactory {
    @id(0xffeeddccbbaa99887766554433221100)
    Create[T: Storable](@1 name: String) -> Log[T]

    @id(0x23232323232323232323232323232323)
    Open[T: Storable](@1 name: String) -> Optional[Log[T]]
}
~~~

Create[String] returns a reference to a resource supporting Log[String]. Follow produces a consumable stream endpoint. Neither call copies a log into the caller. A factory accepting an unfamiliar T needs adequate type metadata to validate its constraints, even if its storage engine keeps opaque encoded entries.

Subsequent examples may omit IDs for readability. Such source is editable input to the compiler's freeze step.

## 3. Source language

A UTF-8 source file belongs to one module. Identifiers use ASCII letters or underscore followed by letters, digits or underscore. Names are case-sensitive. Whitespace separates tokens. A line comment begins with // and ends at the next newline. Newlines have no grammatical significance. Built-in names and keywords are reserved. A qualified name resolves through its module or an explicit import. Ambiguous names are errors.

### 3.1 Core grammar

In this EBNF, braces mean repetition, square brackets mean an optional production and quoted punctuation is literal. Commas separate parameters and arguments. Members within a body follow one another without mandatory delimiters.

~~~text
file       = "module" path { "import" path } { decl }
path       = ident { "." ident }
decl       = [ globalId ] [ "open" ] ( record | choice | enumeration | resource )
           | "alias" ident "=" type
globalId   = "@id" "(" hex128 ")"
localId    = "@" decimal
record     = "struct" ident [ params ] "{" { field | reserved } "}"
choice     = "variant" ident [ params ] "{" { arm | reserved } "}"
enumeration= "enum" ident "{" { enumerator | reserved } "}"
resource   = "resource" ident [ params ] [ ":" types ] "{" { method } "}"
method     = [ globalId ] ident [ params ] "(" [ args ] ")" [ "->" type ]
args       = field { "," field }
field      = [ localId ] ident ":" type [ "=" literal ]
arm        = [ localId ] ident [ "(" type ")" | "{" { field | reserved } "}" ]
enumerator = ident [ "=" decimal ]
reserved   = "reserved" localId
params     = "[" param { "," param } "]"
param      = ident [ ":" constraint ]
constraint = "Message" | "Value" | "Storable" | "Key" | "Resource" | "u64"
types      = type { "," type }
type       = path [ "[" actual { "," actual } "]" ]
actual     = type | decimal
~~~

A hex128 is 0x followed by exactly 32 hexadecimal digits. Decimal integers are unsigned base ten in the range of their use. Draft defaults support true, false, a signed decimal integer in range, None for Optional and quoted strings with JSON escaping. Floating-point defaults and expression evaluation are deferred. The optional open modifier is legal only on enum and variant. No result clause means Unit. An unqualified type parameter cannot shadow another parameter in scope. A constant parameter name in an argument position resolves as a constant by its binding.

### 3.2 IDs and publication

Each nominal declaration and method declaration has a permanent globally scoped 128-bit ID. The compiler allocates fresh IDs for missing declarations during freezing and writes them into the source. It MUST preserve existing assignments. Published source requires explicit IDs. Duplicate global IDs designating different declarations are errors even across modules. A compiler can check only the schemas it knows. An untrusted schema claiming an existing ID does not acquire the publisher's authority.

Structure fields, method parameters, variant alternatives and inline payload fields have positive local u32 IDs unique in their containing scope. Enum numbers use u32 including zero. Tooling assigns missing local numbers deterministically in declaration order from unused numbers above the historical high-water mark. Removed numbers stay reserved. The grammar uses reserved @n inside records, choices and enums. For removed method parameters the compiler must retain retired numbers in published compatibility metadata until a source reservation syntax is adopted. A publisher MUST use prior metadata when evolving a published signature.

A module organizes names and imports. Moving or renaming a declaration can preserve wire identity by retaining its ID and contract. Source compatibility is a separate concern. Transparent aliases introduce no identity.

## 4. Types and values

| Category | Examples | Semantics |
|---|---|---|
| Scalar and text | bool, u64, f32, String, Bytes | Independent values |
| Product | struct, Array | All members present logically, subject to declared defaults |
| Sum | enum, variant, Optional, Result | One selected case |
| Collection | List, Set, Map | Typed elements or entries |
| Resource | File, Camera, Log[String] | Reference to an addressable implementation |
| Stream endpoint | Reader[Bytes], Writer[VideoFrame] | Transfer of a live endpoint with a specific role |
| Runtime metadata | TypeId, Any | Type identity or a dynamically typed value |

Integer widths and signedness are explicit. f32 and f64 denote IEEE 754 binary32 and binary64. String contains Unicode text represented in UTF-8. Bytes is an arbitrary octet sequence. Unit has a single empty value. Bytes and List[u8] have distinct identities. There are no implicit numeric conversions across a wire contract. Absence is explicit through Optional[T].

Array[T,N] has exactly N elements. List[T] is variable length and ordered. Set[K] and Map[K,V] require keys of type Key. Result[T,E] distinguishes an application success from an application error. A timeout or failed RPC remains distinct from either alternative. Map ordering, duplicate key handling, floating-point normalization and concrete collection framing belong to the value encoding specification.

### 4.1 Nominal declarations

~~~text
struct Point {
    @1 x: f32
    @2 y: f32
}

open enum FileKind {
    Regular = 1
    Directory = 2
}

open variant UIEvent {
    @1 Move(Point)
    @2 Key { @1 code: u32 @2 pressed: bool }
    @3 Text(String)
    @4 LostFocus
}

alias Position = Point
~~~

Two independent declarations have distinct identities even if their fields match. Position and Point above are identical after alias expansion. An independently declared Coordinate with the same fields would require explicit conversion. Closed enums and variants reject unknown alternatives. Open declarations require an explicit unknown-case path. A binding MUST never silently map an unknown value to a known case.

Recursive nominal data is permitted through a finite terminating representation, such as a tree with List[Node] children. The compiler rejects infinitely sized required value cycles and cyclic aliases. Resource references terminate layout recursion. Encoding a nominal TypeId never expands the declaration's fields.

### 4.2 Generic constraints

| Constraint | Draft interpretation |
|---|---|
| Message | Any well-formed transferable type, including endpoint-bearing composites |
| Value | Copyable data without resource references or endpoint handles, recursively |
| Storable | A persistable type under its declared storage profile. Excludes live endpoints at any depth |
| Key | A value with standardized equality and canonical key representation |
| Resource | A resource interface, including a concrete generic specialization |
| u64 | An unsigned constant parameter, distinct from a type parameter |

A bare T defaults to Message. Key initially includes bool, integers, String and Bytes. String keys compare by exact UTF-8 bytes with no implicit normalization. Additional key types require defined equality and canonical representation. The storage profile must explicitly support durable resource identity before admitting a reference as Storable. An address alone does not ensure durable identity. Any is limited in this draft to typed, copyable data without handles and has no implicit Key guarantee.

Constraints propagate through generic substitution. A type is invalid if a nested argument fails its constructor's constraint. A concrete type's ability to carry a stream endpoint propagates through products, sums and collections. Implementations MUST validate type declarations and constraints independently of the caller. A claimed prefix alone cannot establish Storable, Key or authorization.

## 5. Resources and interfaces

Resource names carry inherent reference semantics in arguments, results and fields. File, Optional[File] and List[File] denote one reference, an optional reference and a collection of references. Ref[File] is superseded notation. Copying a reference does not delegate permission. Dropping a reference does not destroy its resource.

~~~text
resource Readable {
    Read(@1 offset: u64, @2 size: u32) -> Bytes
}

resource Writable {
    Write(@1 offset: u64, @2 data: Bytes) -> u32
}

resource File : Readable {
    Size() -> u64
}

resource MutableFile : File, Writable {
    Truncate(@1 size: u64)
}

resource Directory {
    Open(@1 name: String) -> File
    OpenDirectory(@1 name: String) -> Directory
}
~~~

Inheritance is nominal, multiple and acyclic. A derived reference may be used wherever a declared base is required. Inheritance includes all base methods with their original identities. Identical inherited declarations reached through multiple paths collapse only if their declaring specializations also match. Distinct inherited operations with the same name require qualification or a typed base view. Redeclaring a method cannot override an inherited wire identity. Draft 0.1 forbids overloading within one declaring interface.

Every resource can be viewed through the built-in Resource type. An endpoint MAY implement independent additional interfaces. The runtime exposes the following typed operations logically through Resource.

~~~text
Query[T: Resource]() -> Optional[T]
Supports[T: Resource]() -> bool
ListInterfaces() -> List[TypeId]
~~~

A successful query returns a typed view of the same endpoint. An unsupported or undisclosable interface may yield None. Transport failure remains a separate error. Queries and inspection honor GPE-006 disclosure and delegation limits. The typed view does not expand the caller's authority. Resource is represented by its built-in TypeId. The runtime methods require reserved published declaration IDs before interoperable deployment.

## 6. Stream endpoints

~~~text
struct ProcessIO {
    @1 stdin: Writer[Bytes]
    @2 stdout: Reader[Bytes]
    @3 stderr: Reader[Bytes]
}

resource Transform[T,U] {
    Apply(@1 input: Reader[T]) -> Reader[U]
}
~~~

Writer[T] produces T values and Reader[T] consumes them. The type describes the holder's role in every position, including nested fields. A returned Writer gives the caller the producing endpoint. Passing a Reader transfers the consuming endpoint to the callee. Earlier GPE-001 Stream[T] examples map to Reader[T] when the recipient consumes, and Writer[T] when the recipient produces.

Endpoints are affine by default. A holder may release or transfer an endpoint once and cannot independently duplicate it. A structure containing an endpoint inherits that restriction. Multiple consumers require explicit subscriptions or fan-out. A runtime without static move checking MUST enforce single ownership dynamically. Endpoint types and user-defined generic constructors are invariant unless an explicit interface inheritance rule applies.

The stream protocol defines attachment, flow control, cancellation and completion. Reliable ordered delivery is the default from GPE-001. A method returning multiple endpoints may require different contracts per endpoint. Annotation syntax is deferred. After uncertain transfer, a runtime MUST prevent independent use by both parties until ownership is resolved or the endpoint is invalidated. Exact claim, rollback, retry and nested transfer protocols remain open.

## 7. Generic specialization

A concrete nominal specialization is identified by its declaration ID and ordered, fully resolved argument identities, including constants. Declaration parameters are positional. An unresolved type variable cannot appear in a concrete wire TypeId. Generic declarations themselves belong in schema metadata.

| Parameter belongs to | How it affects a call |
|---|---|
| Declaring resource | All actual arguments enter the specialized declaring interface TypeId and therefore the selector |
| Method | Actual arguments appear in declaration order immediately after the dispatch identity |
| Ordinary parameter | Its value follows according to the resolved signature |

~~~text
resource DualLog : Log[String], Log[u64] {
}

resource BatchLog[T: Storable] : Log[List[T]] {
    AppendSingle(@1 value: T)
}

resource Collection[T] {
    Map[U](@1 transform: Transform[T,U]) -> Collection[U]
}
~~~

DualLog has two distinct First methods even though both return u64 and neither takes an argument. BatchLog[String] inherits Append from Log[List[String]]. Its selector is exactly the one used by a direct Log[List[String]] client. The compiler recursively substitutes type arguments before resolving inherited method identity.

For Collection[String].Map[u64], the declaring type is Collection[String]. The implicit method argument is the single byte 09. The explicit argument is a reference supporting Transform[String,u64]. Method type parameters remain part of the static signature even when lowered to runtime IDs.

A factory MAY accept opaque encoded values, resolve descriptors reflectively or limit support to compiled specializations. Unknown type, unavailable metadata, invalid constraint and unsupported specialization are distinct outcomes. A provider MUST reject an unsupported call before executing application logic. For Open[T], an existing log of an incompatible element type cannot be reinterpreted as Log[T].

## 8. Type identity and schema identity

| Identifier | Meaning |
|---|---|
| Qualified name | Source-level lookup and display |
| DeclarationId | Stable 16-byte identity of a nominal declaration |
| MethodId | Stable 16-byte identity of a method declaration |
| TypeId | Canonical byte sequence for a concrete type |
| SchemaId | Fingerprint of an exact schema under a future canonical schema format |
| Selector | Compact 8-byte dispatch key for a method of a concrete declaring interface |

A compatible field or method addition preserves nominal identity. The exact schema changes. The compiler MUST retain existing declaration and method IDs. Generic identities contain argument TypeIds, never evolving schema fingerprints. A receiver requiring an exact layout must obtain the corresponding schema information through a separate contract.

TypeId is itself a built-in value type. Its own TypeId is 21. When a generic call expects T = String, its implicit argument is 0e. There is no additional 21 marker or TypeId length in the generic argument sequence.

## 9. Canonical TypeId representation

All byte codes below are hexadecimal. Each built-in begins with one byte. Arguments follow in prefix order. A decoder can locate the end of one TypeId without accessing schemas. It needs declaration metadata to interpret unfamiliar values and verify nominal semantics.

### 9.1 Built-in assignments

| Code | Type | Code | Type |
|---|---|---|---|
| 00 | Unit | 08 | i64 |
| 01 | bool | 09 | u64 |
| 02 | i8 | 0a | i128 |
| 03 | u8 | 0b | u128 |
| 04 | i16 | 0c | f32 |
| 05 | u16 | 0d | f64 |
| 06 | i32 | 0e | String |
| 07 | u32 | 0f | Bytes |

| Code | Constructor or type | Following bytes |
|---|---|---|
| 10 | List[T] | TypeId(T) |
| 11 | Optional[T] | TypeId(T) |
| 12 | Set[K] | TypeId(K) |
| 13 | Reader[T] | TypeId(T) |
| 14 | Writer[T] | TypeId(T) |
| 15 | Array[T,N] | TypeId(T), VarUInt(N) |
| 16 | Map[K,V] | TypeId(K), TypeId(V) |
| 17 | Result[T,E] | TypeId(T), TypeId(E) |
| 20 | Resource | None |
| 21 | TypeId | None |
| 22 | Any | None |
| 23 | IPv6Address | None |
| 24 | UUID | None |
| 70 | Unsigned literal argument | VarUInt(value), legal only in an argument position that permits constants |

Unused bytes below 80 are reserved. Unknown tags MUST be rejected. Ordinary Glow interfaces, including File and Screen, use the same nominal encoding as application interfaces.

### 9.2 Nominal types

~~~text
bit         7       6 5       4 3 2 1 0
            1       kind      arity code

encoding    prefix | declaration ID (16 bytes) | [extended arity] | arguments
~~~

| Prefix range | Kind | Zero-argument form |
|---|---|---|
| 80–9f | struct | 80 |
| a0–bf | enum | a0 |
| c0–df | variant | c0 |
| e0–ff | resource | e0 |

The prefix equals 0x80 OR (kind shifted left by 5) OR min(arity,31), with kind 0, 1, 2 or 3 in table order. IDs use the 16 octets in published hex order, most significant byte first. No platform-specific UUID field swapping is allowed.

Arity codes 0 through 30 directly give the number of actual arguments. Code 31 requires a VarUInt **after** the ID giving the full count, 31 through 255. Smaller counts in extended form are invalid. Each argument is one TypeId or 70 followed by a VarUInt for a constant. Array uses its known second-argument kind and omits 70. Generic enums are reserved by the binary layout and disallowed by this draft's language grammar.

Kind and arity are framing information. On resolving a declaration, the runtime MUST check the claimed kind, arity, argument categories and constraints. A syntactically valid TypeId for an unknown declaration may be retained as opaque metadata. Parsing it never proves that the declaration exists or is trusted.

### 9.3 VarUInt and limits

VarUInt here is unsigned LEB128 for a u64. Each byte contributes its low seven bits, least significant group first. Bit 7 indicates continuation. Zero is 00. The shortest encoding is mandatory. Reject overflow, an unterminated sequence, more than ten bytes or a tenth byte greater than 01. This rule applies to TypeId constants and counts only.

Draft limits are 4,096 encoded bytes per TypeId, 32 nested type nodes including the root and 255 actual arguments per nominal constructor or generic method. A literal consumes bytes and an argument slot. Bound parser work before allocating. Limit the entire call independently at the RPC layer. Array bounds do not authorize corresponding memory allocations.

A standalone TypeId must consume its entire input. Inside a stream of arguments the decoder consumes exactly one expression and leaves the next byte untouched. A runtime may compare validated canonical encodings byte for byte. It MUST NOT assign an alternative encoding to an existing identity.

### 9.4 Positive and negative vectors

The following complete encodings are hex. Spaces are omitted.

| Type | Encoded bytes |
|---|---|
| u64 | 09 |
| List[u64] | 1009 |
| Optional[Bytes] | 110f |
| Map[String,List[Optional[f64]]] | 160e10110d |
| Array[u8,16] | 150310 |
| Array[Array[f32,4],4] | 15150c0404 |
| Array[u8,128] | 15038001 |
| Log[String] | e100112233445566778899aabbccddeeff0e |
| Log[u64] | e100112233445566778899aabbccddeeff09 |
| LogFactory | e0102132435465768798a9bacbdcedfe0f |
| Matrix[f32,4,4] with an illustrative struct ID | 83aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0c70047004 |

Invalid standalone encodings include 18 (reserved), 10 (missing element), 1609 (missing map value), 15038000 (overlong zero), 7004 (bare literal), 090e (trailing bytes), e0ff (truncated declaration ID) and e100112233445566778899aabbccddeeff (missing nominal argument). In a two-type argument sequence 090e is valid and means u64 followed by String.

## 10. Handshake-free dispatch

A method's complete dispatch identity is the pair of its MethodId and the canonical TypeId of its concrete **declaring** interface. A call through a derived view uses the original declaring interface after substitution. A non-generic declaring interface contributes its zero-argument TypeId as well. This uniform rule avoids a special case for ordinary methods.

### 10.1 Compact selector

This draft proposes the following reproducible 64-bit selector derivation. It is a dispatch index with no authentication or authorization semantics.

~~~text
domain    = ASCII("Firefly/dispatch/v1")        // no terminator
material  = domain || MethodId16 || DeclaringTypeId
selector  = first 8 octets of SHA-256(material)
~~~

The selector is sent in digest byte order. A numeric implementation interprets it as big-endian u64. Method names, parameter names, result schemas, method-level generic arguments and the endpoint address are excluded. Both compiler and dynamic runtime MUST compute the same bytes.

### 10.2 Call layout

The RPC envelope must unambiguously indicate compact or extended mode before the following body. Flag allocation and the rest of the envelope are deferred.

~~~text
Compact  = Selector8  | MethodActuals | EncodedArguments
Extended = MethodId16 | DeclaringTypeId | MethodActuals | EncodedArguments
~~~

The method declaration determines the number and order of MethodActuals. Type arguments use canonical TypeIds. Constant arguments use 70 followed by VarUInt. No count is transmitted. A non-generic method has an empty MethodActuals section. The explicit arguments are decoded against the substituted signature. Unknown methods are rejected without attempting to infer argument boundaries from the remaining bytes.

The runtime resolves the destination endpoint, selects the declaring operation, validates implicit arguments and constraints, resolves the explicit parameter types, validates arguments and authorizes the operation before invoking it. Resource implementations may perform additional authorization checks at commit time. A response is correlated by the RPC layer. The selector alone does not identify a request or provide deduplication.

### 10.3 Collision and mismatch handling

The compiler and provider MUST detect known collisions across all installed methods, including inherited specializations and independently exposed interfaces. A compact key mapping to multiple distinct identities MUST be rejected before invocation. Extended mode can select the exact pair. Conflicting definitions that claim the same full identity require schema or publisher resolution and MUST NOT be dispatched by guessing.

A provider cannot detect an unknown caller's unrelated identity colliding with one locally unique selector. For strict dispatch the caller MUST use the extended form or a trusted, previously verified association of the intended operation with the endpoint's dispatch table. Extended dispatch is available on the first request. Even extended identity does not prove that the provider is trusted or that the caller has permission.

A definitive pre-execution ambiguity error permits an extended retry. A timeout does not establish non-execution. The GPE-004 and GPE-007 operation identity and retry rules still apply. Handshake-free dispatch means no selector negotiation round trip. Transport establishment, missing schema retrieval and authentication can require communication.

### 10.4 Reproducible selector vectors

The IDs refer to the module in §2. Each row gives the entire compact body prefix before the first explicit value.

| Invocation | Selector | MethodActuals | Compact prefix |
|---|---|---|---|
| Log[String].Append | 023128734f0a6cd3 | empty | 023128734f0a6cd3 |
| Log[u64].Append | 8c0ee915d34e8e3e | empty | 8c0ee915d34e8e3e |
| LogFactory.Create[String] | d08897586a696042 | 0e | d08897586a6960420e |
| LogFactory.Create[u64] | d08897586a696042 | 09 | d08897586a69604209 |
| LogFactory.Create[List[u64]] | d08897586a696042 | 1009 | d08897586a6960421009 |

For example, the extended prefix for LogFactory.Create[u64] is the concatenation below. The final 09 is the method argument. The factory has zero resource parameters.

~~~text
ffeeddccbbaa99887766554433221100
e0102132435465768798a9bacbdcedfe0f
09
~~~

## 11. Evolution and introspection

A publisher MUST preserve the behavioral contract of every retained ID. Structural similarity never establishes identity. An incompatible declaration requires a new nominal ID. An incompatible operation may be introduced under a fresh MethodId while retaining the previous operation for its promised compatibility period. Removing required behavior from an existing interface breaks that interface.

| Change | Draft rule |
|---|---|
| Rename or move without changing IDs | Wire-compatible if semantics are preserved. Source names may break |
| Reorder fields or named parameters | Wire-compatible only where the encoding binds by stable ID. Positional source callers may break |
| Add an optional field or defaulted parameter | Compatible only when both omission and ignoring the extension preserve behavior |
| Change a default | Breaking if it alters interpretation of previously valid omissions |
| Add a required field, change an existing type or endpoint direction | Breaking |
| Add a method | Old callers can continue. New callers must establish support before depending on it |
| Add a base interface | Existing providers do not necessarily implement it. Prefer a new derived interface |
| Add an alternative | Open declarations permit unknown cases when safely handled. Closed declarations require a new contract |
| Reorder generic parameters, change their meaning or tighten accepted constraints | Breaking |
| Reuse a retired field, method or alternative ID | Forbidden |

A newly requested read-only mode cannot safely be ignored if the prior behavior allows writes. Callers must establish support for mandatory semantics or use a distinct operation. An optional field carrying a live endpoint also needs explicit cleanup semantics for unknown fields. Unknown data must never leak transferable authority simply because an older decoder skips it.

The compiler SHOULD emit portable metadata with module and declaration names, IDs, kind, constraints, ordered arguments, base interfaces, member IDs, requiredness, defaults, reserved IDs, signatures and type references. Descriptors for generic declarations must represent unresolved parameters symbolically. A concrete wire TypeId always has fully instantiated arguments.

A schema revision is a publisher's compatibility label. A SchemaId identifies an exact descriptor. Canonicalization of recursive descriptor graphs, dependency revisions, source-only names and documentation is deferred. Static clients need no live schema service. A dynamic client MAY use trusted package metadata, an authorized registry or runtime introspection. Unknown or conflicting descriptors must not lead to speculative invocation.

## 12. Tooling and conformance

A freeze operation assigns missing IDs and makes them visible for source review. Re-running it against unchanged inputs MUST preserve assignments. A compatibility checker compares the proposed schema with a published baseline, including deleted IDs. Generated bindings must preserve wire widths, type arguments, declaring interface identity and endpoint roles even where a host language erases them.

A conforming implementation should demonstrate the following cases across independently generated clients and providers.

1. Accept the module in §2. Freeze an unnumbered equivalent and preserve all assigned IDs on the second pass.
2. Reject duplicate IDs, invalid arity, wrong constant kinds, cyclic inheritance, illegal key types and nested live endpoints in Storable arguments.
3. Accept a recursive tree and reject a required inline cycle that has no finite representation.
4. Reject structurally identical independent types where the other nominal type is required.
5. Produce the exact positive TypeIds and selectors in §§9–10. Reject the malformed standalone vectors, overflow, depth violations and noncanonical extended arity.
6. Resolve a diamond once, retain distinct Log specializations and verify that First dispatches separately even though its parameter list is empty.
7. Invoke multiple Create specializations with one selector. Reject an unsupported specialization before any log is created.
8. Simulate a compact collision and confirm rejection before execution. Verify extended dispatch selects the exact operation on the first attempt.
9. Transfer a Reader once, reject reuse and preserve the original resource identity after an interface query.
10. Verify that an older provider cannot silently accept an unsupported mandatory semantic change. Test both upgrade directions.

These are prospective implementation tests. This document supplies encoding vectors and does not claim compiler or runtime conformance.

## 13. Boundary with binary value encoding

The next specification can assume that the operation and its explicit parameter types have already been resolved. It should define how a value of each known type becomes bytes, including how a receiver locates the next value or safely skips one.

| Decision for the next document | Required property |
|---|---|
| Fixed and variable-width numbers, byte order and floating point | Cross-language decoding with preserved widths |
| Text, bytes and collection lengths | Explicit units, bounds and malformed input behavior |
| Structs and RPC parameter records | Stable field identity, absence, defaults and skippable unknown fields |
| Dense fixed-layout records and arrays | Defined compatibility boundary and predictable stride |
| Enums, variants, Optional and Result | Stable discriminants and safe unknown-case framing |
| Maps and sets | Canonical key equality, duplicate handling and ordering |
| Resource references and endpoint descriptors | Identity, authorization context and safe ownership transfer |
| Dynamic values and stored data | Enough schema and framing information to interpret or preserve unknown values |

The first proposed design exercise is to encode a scalar-rich Point array, an evolving FileInfo record and a generic Create[u64] request. Compare overhead and compatibility with the same three examples before committing to one layout or introducing multiple encoding profiles.
