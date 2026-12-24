# Firefly Binary Encoding

**Draft 0.1 · 19 December 2026**  
Companion to *Firefly IDL and Type System*, draft 0.1. Proposed wire format for Glow.

## 1. Contract

A Firefly value is decoded against a concrete type. The method signature, stream contract or storage context supplies that type. Ordinary records carry no field IDs, field counts, schema revisions or type tags. Compatible revisions share a nominal identity and a common sequence of fields. A byte boundary lets either side recognize where that sequence ends.

This document defines value bytes, including how they fit inside a bounded call or stream item. Packet headers, dispatch mode selection, routing, authentication, retransmission, flow control and stream transfer protocols belong to their respective bindings. Static peers can exchange these values on the first call.

MUST, SHOULD and MAY express requirements, recommendations and permissions. Hexadecimal byte sequences appear in wire order. All lengths measure octets unless explicitly described as counts. There is no implicit alignment or padding.

### 1.1 IDL amendment

Add two built-in integer types to the IDL scalar and Key sets. Each satisfies Value and Storable. Both retain a distinct identity under generic substitution, dispatch and type checking.

| Type | TypeId byte (hex) | Range | Representation |
|---|---|---|---|
| VarInt | 18 | −2⁶³ through 2⁶³−1 | ZigZag followed by VarUInt |
| VarUInt | 19 | 0 through 2⁶⁴−1 | Shortest unsigned LEB128 |

This draft extends IDL §9.1 and §9.3. Replace the reserved-tag negative test 18 in §9.4 with 1a. Existing TypeIds and constant argument encodings are unchanged. An older implementation that encounters an unsupported type tag must reject it. For example, List[VarUInt] has TypeId 10 19, distinct from List[u64] at 10 09. The TypeId bytes are absent from ordinary list values.

## 2. Boundaries

Use the following notation throughout.

| Expression | Meaning |
|---|---|
| U(n) | VarUInt encoding of n |
| X ‖ Y | Concatenation |
| frame(X) | U(byte length of X) ‖ X |
| E(T, v) | Complete encoding of value v of type T |
| B(T, v) | Encoding when the enclosing construct supplies an exact byte boundary |

For a struct, B is its sequence of fields and E is frame(B). For every other type B equals E. Resolve aliases and substitute generic arguments before applying the rule. Method parameter lists and inline record arms behave as anonymous structs.

Use E at standalone entry points, for every record field and wherever a rule does not explicitly request B. Use B only inside an explicitly bounded slot, such as a variant payload, a shared stride, an Any payload or a bounded RPC argument block. A nested struct field always carries its own length, even in final position. A String or Bytes always retains its length.

A decoder MUST restrict each bounded read to its declared region, including reads of length prefixes. A standalone E or bounded B must consume its entire region. Skipping an unknown record suffix counts as consumption. Extra bytes outside a complete standalone value are invalid. An enclosing frame cannot lend bytes to a truncated inner value.

## 3. Scalars

| Type | E |
|---|---|
| Unit | Zero octets |
| bool | 00 for false, 01 for true. Reject other bytes |
| u8, u16, u32, u64, u128 | Exactly 1, 2, 4, 8, 16 bytes respectively, little-endian |
| i8, i16, i32, i64, i128 | Same widths, little-endian two’s complement |
| f32, f64 | IEEE 754 binary32 or binary64 bits, little-endian |
| VarUInt, VarInt | As below |
| Bytes | frame(raw octets) |
| String | frame(well-formed UTF-8), without normalization or an added terminator |
| IPv6Address | 16 octets in network order |
| UUID | 16 octets in the order of the hex pairs in standard UUID text |
| TypeId | One canonical recursive TypeId per IDL §9, as amended above |

Fixed widths apply at every magnitude, including zero and small counters. Floating-point encoders MUST preserve signed zero and NaN bits. Bindings that cannot preserve those bits in native arithmetic must expose a bit-preserving path for lossless forwarding. Reject malformed UTF-8, including overlong forms and encoded surrogate code points. A leading U+FEFF is data.

TypeId parsing retains the IDL limits of 4,096 bytes, depth 32 including the root and 255 actual arguments per nominal constructor or generic method. Its internal ID byte order and dispatch selector byte order are independent of scalar integer byte order.

### 3.1 Variable integers

U emits the low seven bits first. Set the high bit when more groups follow. Shift right by seven and repeat until the remaining value is zero. Emit at least one byte. Reject unterminated, overflowing and non-minimal forms. A tenth byte, if present, must equal 01.

For VarInt, map x ≥ 0 to 2x and x < 0 to −2x−1, then emit U of the result. For even u return u/2. For odd u return −1−floor(u/2). Evaluate these formulas in mathematical integers or with equivalent overflow-safe operations.

| Value | Hex |
|---|---|
| u32(300) | 2c 01 00 00 |
| i16(−2) | fe ff |
| VarUInt(0) | 00 |
| VarUInt(127) | 7f |
| VarUInt(128) | 80 01 |
| VarUInt(300) | ac 02 |
| VarInt(−1) | 01 |
| VarInt(1) | 02 |
| VarInt(−65) | 81 01 |
| VarInt(2⁶³−1) | fe ff ff ff ff ff ff ff ff 01 |
| VarInt(−2⁶³) or VarUInt(2⁶⁴−1) | ff ff ff ff ff ff ff ff ff 01 |
| String("π") | 02 cf 80 |
| f32(−0.0) | 00 00 00 80 |

## 4. Records and evolution

The compiler orders fields by increasing stable local ID. Gaps occupy zero slots. A writer emits E of every field in its published layout, including default values and explicit None. The same rule applies to method parameters. A source-level argument omitted by a caller is materialized by its binding.

A reader processes each known slot in order.

1. If bytes remain, decode the complete field. Any failure, including a partial value, fails the record.
2. At the exact end, a field whose complete encoding always occupies zero bytes takes its unique value. Otherwise use its declared default, or None for an Optional without a declared default. Reject a missing required field. Continue through the remaining fields.
3. After the last known slot, skip to the record boundary. The remainder is an opaque extension. Its contents cannot be validated against the older schema.

A publisher MUST retain every existing slot, its concrete wire type and its omission semantics. New slots must have IDs above the historical high-water mark and must admit omission through an explicit constant default or Optional. Both ignoring the extension and supplying its default must be behaviorally safe. Defaults must be representable by the field type. Source reordering is safe for the wire when IDs persist.

A retired slot still consumes its original encoding. Tooling must retain its type and a compatible value to emit, or keep the field deprecated in the declaration. A bare reservation cannot reconstruct a former slot. Never reuse an ID or fill an earlier gap. Changing u64 to VarUInt requires a new field or contract. A new required behavior, such as mandatory read-only access, needs a distinct operation or verified support.

### 4.1 Nested example

~~~text
struct Pixel {
    @1 intensity: u8
    @2 alpha: u8 = 255
}

struct Sample {
    @1 pixel: Pixel
    @2 flag: bool
}
~~~

Revision 1 of Pixel contains only intensity. Revision 2 adds alpha. Sample is unchanged.

| Complete Sample | Wire bytes | Interpretation |
|---|---|---|
| Revision 1 | 03 01 2a 01 | New reader supplies alpha 255 and reads true |
| Revision 2 | 04 02 2a 80 01 | Old reader skips 80 inside Pixel and reads true |
| Malformed | 03 02 2a 80 | Pixel ends at the outer boundary. Required flag is missing |

The inner length separates future Pixel fields from flag. Re-encoding through an older typed application may discard alpha. A transparent relay SHOULD preserve the original bounded bytes. An editor that promises lossless updates must retain unknown data or decline the update.

## 5. Collections

### 5.1 Lists and arrays

List[T] starts with U(element count). Array[T,N] takes its count from N and omits the count on the wire. The following rules apply after that step, including when the count is zero.

For every immediate element type except a struct, concatenate E of the elements in order. Thus List[u32] uses a count and packed four-byte integers. List[String] uses a count and individually sized strings. List[Optional[Point]] uses ordinary Optional encodings. Each inner list in a nested list follows its own rule.

For an immediate struct element type, emit exactly one U(stride) followed by the elements. The stride measures bytes per record body.

| Stride | Element representation |
|---|---|
| s > 0 | Exactly s bytes of B per element. No element length or padding |
| 0 | One complete E per element, including each record’s byte length |

A canonical writer uses positive stride exactly when the collection is nonempty and all encoded bodies share a single positive length. In every other case it writes zero. An empty List[Point] is 00 00. An empty Array[Point,0] is 00. Two empty structs in a list encode as 02 00 00 00. A decoder MUST reject positive stride for zero elements. Readers MUST also accept zero stride with equal body lengths, allowing a streaming producer to use that valid, noncanonical form when it cannot precompute lengths.

The stride header depends only on the immediate element kind. It remains present if a later revision adds a variable-length field. An encoder can derive stride statically for a fixed layout. For variable layouts it can measure encoded sizes first. The reader MUST use the transmitted stride, even when its local schema has a different size. For each positive stride, restrict decoding to the next s bytes and apply §4 independently. Never infer a slot count by dividing a byte length by the local struct size.

### 5.2 Worked example

~~~text
struct Point {
    @1 x: f32
    @2 y: f32
}
~~~

List[Point] containing (1, 2) and (3, 4) occupies 18 bytes.

~~~text
02 08
00 00 80 3f  00 00 00 40
00 00 40 40  00 00 80 40
~~~

Append @3 layer: u16 = 0. The same coordinates on layers 7 and 9 occupy 22 bytes.

~~~text
02 0a
00 00 80 3f  00 00 00 40  07 00
00 00 40 40  00 00 80 40  09 00
~~~

An old reader advances ten bytes for each point, ignoring the last two. A new reader of the first list advances eight and supplies layer zero twice. For one million original points, the header is c0 84 3d 08 and total size is 8,000,004 bytes. Direct memory views require matching endian, layout, alignment, lifetime and validation guarantees.

For a struct with a single String field, the values "a" and "bc" have different body lengths. Their list is 02 00 02 01 61 03 02 62 63. The first 02 counts records. The next 00 selects individual framing. The lengths 02 and 03 bound the two bodies.

### 5.3 Maps and sets

Set[K] is U(count) followed by complete keys. Map[K,V] is U(entry count) followed by repeated E(K,key) ‖ E(V,value). A struct map value therefore has its own length. Neither container adds a stride. K must satisfy Key.

Sort by the complete encoded key, comparing unsigned octets lexicographically with a proper prefix first. Reject duplicates and out-of-order keys. This ordering includes any length prefixes and may differ from language-level numerical or alphabetical order. String equality uses the exact UTF-8 sequence. Map[u16,bool] with 256 mapped to true and 1 mapped to false is 02 00 01 01 01 00 00.

## 6. Alternatives and dynamic data

| Type | Encoding |
|---|---|
| Optional[T] | 00 for None, or 01 ‖ E(T,value) for Some |
| enum | U(declared u32 number) |
| variant | U(positive u32 arm ID) ‖ frame(B(payload)) |
| Result[T,E] | Variant framing with tag 0 for Ok(T), 1 for Err(E) |
| Any | TypeId(T) ‖ frame(B(T,value)) |

Reject any other Optional or Result tag. A payload-free arm uses Unit and has length zero. An inline record arm uses the record body rule. A known arm must decode completely within its frame. For example, Ok(300) in Result[VarUInt,String] is 00 02 ac 02. Some(Unit) is 01. Any containing u16(300) is 05 02 2c 01.

Unknown closed enum numbers and variant arms fail. An open enum exposes the unknown number. An open variant exposes the unknown tag and opaque payload, subject to transfer restrictions in §7. A binding must never map unknown cases to a known case.

Any is restricted recursively to copyable data without resource references or stream endpoints. Its TypeId establishes nominal identity. Decoding still requires a trusted compatible declaration and evidence that the sender’s schema satisfies the restriction. An unresolved payload may be retained as uninterpreted frame bytes under an appropriate transport policy. It must not be exposed as a validated Any. An older declaration alone cannot certify unknown extensions.

## 7. Resources and endpoints

In the Glow IPv6 address profile, Resource and every concrete resource interface encode as one IPv6Address in the agreed Glow routing context. The expected interface comes from the type. The profile assumes a service port supplied by the routing context, so no port or interface ID is repeated. Absence uses Optional. A binding without the necessary routing context must fail resolution. A reference grants no permission by itself. Durable storage requires a profile that preserves resource identity across address changes.

Reader[T] and Writer[T] each encode as frame(transfer descriptor). The declared type determines direction and item type. The binding must define descriptor bytes, validation, peer and session association, one-time ownership transfer, rejection and cleanup. Without such a binding, encoding or accepting a live endpoint is unsupported. This draft standardizes only the descriptor boundary.

A binding MUST account for transfers independently of successful field decoding and release unclaimed transfers on skip, failure or cancellation. Do not commit any transfer before validating the entire message and authorizing the operation. Without independent cleanup, publishers MUST NOT place live transfers in skippable extensions or unknown arms. Apply these checks after generic substitution and recursively through composites. An opaque byte suffix is insufficient to discover embedded transfers.

## 8. Calls and streams

The RPC envelope bounds the call and identifies the dispatch mode. Decode the IDL dispatch prefix and method actuals, resolve the signature, substitute generic arguments and interpret the remaining argument region as B of the parameter record. A successful response with a dedicated bounded result region uses B of the declared return type. An omitted return type means Unit. Transport errors are outside Result.

The compact call for LogFactory.Create[u64]("events") uses 16 bytes before envelope overhead.

~~~text
d0 88 97 58 6a 69 60 42    compact selector
09                         method type argument u64
06 65 76 65 6e 74 73       String argument
~~~

The explicit argument record has no additional length here. A transport carrying consecutive calls must supply distinct call boundaries. Dispatch collision handling and extended dispatch remain as defined in the IDL.

A stream binding with an exact byte boundary per item uses B(T,item). A binding that concatenates complete values uses E(T,item) with an independent item count or equivalent progress guarantee for zero-byte types. Bindings must specify which boundary they provide. An item of type List[Point] carries the list header once. A sequence of separately framed Point items has no implicit shared stride.

## 9. Validation and conformance

A conforming encoder produces the canonical representation unless an enclosing profile permits the streaming exception of §5.1. Canonical bytes are relative to the exact writer schema, floating-point bits and binding context. Distinct compatible revisions may encode the same logical value differently. A decoder cannot certify canonicality of an unknown suffix. Protocols comparing encoded bytes across revisions must establish an exact schema and profile or retain the original bytes.

Decoders MUST check lengths against remaining bytes before slicing, check multiplication and addition before computing offsets, and enforce limits on total bytes, nesting depth, elements, allocations and work. For positive stride check count ≤ floor(remaining / stride) before multiplication. For zero-size types, enforce element limits even if no bytes are consumed. Apply equivalent checks to fixed Array bounds. Report unsupported types, resource limit failures and malformed values separately where practical. A failed call must not invoke application logic.

### 9.1 Rejection vectors

Each row is a complete input. Point uses the two-field declaration in §5.2.

| Type | Hex | Failure |
|---|---|---|
| VarUInt | 80 00 | Non-minimal zero |
| VarInt | 80 | Missing continuation group |
| VarUInt | ff ff ff ff ff ff ff ff ff 02 | Overflow |
| u32 | 01 | Truncated fixed-width integer |
| String | 02 c0 80 | Invalid UTF-8 |
| Optional[u8] | 01 | Missing value |
| List[Point] | 00 08 | Empty list with positive stride |
| List[Point] | 02 08 00 00 00 00 00 00 00 00 | Missing second body |
| List[Point] | 01 06 00 00 80 3f 00 00 | Partial y within the stride |
| Set[u8] | 02 05 05 | Duplicate key |
| Result[Unit,u8] | 00 01 ff | Unexpected data in Unit payload |
| TypeId | 1a | Reserved built-in tag |

### 9.2 Interoperability checklist

Implementations should test old writer to new reader and new writer to old reader for nested records, arrays, list strides, method arguments and inline variant records. Test fields appended after a variable-length field, an empty body, a missing required slot, and a partial value at a boundary. Verify that a skipped suffix cannot shift the next item or leak a transfer.

The remaining integration work covers publication of the two new TypeId assignments, RPC envelope framing, binding-specific transfer descriptors and concrete deployment limits. None of these requires transmitting field IDs with ordinary values.
