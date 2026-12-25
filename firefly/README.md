# Firefly draft 0.1

`src/idl/index.js` is the ES module entry point for Node.js and browsers.
It implements the draft IDL and the binary draft's VarInt and VarUInt amendment.
The [archived JavaScript prototypes](../archive/javascript/) and Phase 1 registry
use separate dialects. The [RPC runtime](src/rpc/index.js) uses the current IDL.

## Try it

Run from `firefly/` with Node.js 24. The runtime has no package dependencies.
Tests use the built-in Node.js test runner.

```sh
npm test
node idl.js check storage.firefly
node idl.js check keyvalue.firefly
node idl.js freeze storage.firefly
node idl.js compare storage.firefly storage.firefly
python3 -m http.server 8765 --bind 127.0.0.1
```

Open [the browser smoke test](http://127.0.0.1:8765/idl.html) to verify the
LogFactory example, in-memory RPC round trip and typed log subscription. Web Crypto requires localhost or a secure context.

`check` and `freeze` take a root file followed by any imported files.
Freeze writes the numbered source to stdout. Save that output separately and
review the IDs before publishing. Retain all previously published record and
argument slots. Freeze uses only the IDs present in its input.

`compare old.firefly new.firefly` checks two self-contained revisions and
exits nonzero on structural incompatibilities. For imported schemas call
`compatibility(compile(old, oldImports), compile(next, nextImports))`.
This compares one baseline at a time. Preserve historical reservations and
check behavior separately, especially when an older peer could ignore a field.

## Construct and resolve a call

```js
import {readFileSync} from 'node:fs'
import {compile, dispatchTable, encodeArguments, decodeArguments, hex} from './src/idl/index.js'

const schema = compile(readFileSync('storage.firefly', 'utf8'))
const call = await schema.call('LogFactory', 'Create', ['u64'])
const args = encodeArguments(schema, call, {name: 'events'})
const body = new Uint8Array([...call.compact, ...args])
console.log(hex(body)) // d08897586a69604209066576656e7473

const resolve = await dispatchTable(schema, ['LogFactory'])
const request = resolve(body, 'compact')
console.log(decodeArguments(schema, request.call, request.arguments))
```

Install all exposed interfaces of one endpoint in the same table. Use
`call.extended` and mode `'extended'` when exact dispatch identity is required.
Select an ambiguous inherited method by calling through the desired base.
The provider must check specialization support, validate arguments and
authorize the call before invoking application code. The example handles
the call body only. RPC packet framing, transport and execution are separate.

## RPC

See [idl.html](idl.html) for a runnable caller and provider. It passes IPv6/UDP
packets in memory between independently compiled schemas. No sockets are opened.

- Create one `createCaller({schema, local, send})` per source endpoint and one
  `await createProvider({schema, local, resources, send, authorize, disclose, invoke})`
  per destination. List every interface of the destination in `resources`.
- For `const op = await schema.call('Log[u64]', 'Append')`, use
  `await caller.invoke(destination, op, {value: 300n}, {peer, signal})`.
  Calls default to extended identity. Use `mode: 'compact'` with verified
  selector mappings. Pass the expected responder identity in `peer` when available.
- `send({from, to, bytes})` delivers one complete datagram. Endpoints are
  `{address, port}` with canonical address strings. Use port 5050 for services.
  `encodeDatagram` and `decodeDatagram` implement the direct IPv6/UDP format.
  The decoder returns undefined for malformed packets. It provides no authentication.
- After checking origin, destination, policy and integrity, the binding calls
  `receive({from, to, bytes, verified: true, principal, truncated: false})` on
  the provider or caller. Only trusted binding code sets these flags. Use a
  stable string for the authenticated principal or delegation context. Keep it
  undefined on both sides for an isolated local binding. Await provider delivery
  and handle send failures at the binding. Enforce congestion and ingress limits there.
- The provider checks optional `supports(call, context)`, decodes arguments,
  checks `authorize(call, args, context)`, then runs `invoke(call, args, context)`.
  The required `disclose(context)` gate controls replies and cached replays.
  Context includes endpoints, principal, invocation ID and an AbortSignal.
  Only throw `new RpcError(Code.Cancelled)` when cancellation prevented the effect.
  Return application Result values normally. Endpoint-bearing calls require a [stream session](#typed-streams).
- To allow a Unit notification, pass a `notifications` Set of permitted method
  IDs to both sides and use `caller.notify(destination, op, args)`. Notifications
  have no replies, retries or duplicate protection.

The default datagram limit is 65,507 bytes and capacity is 256 entries per
caller or provider. Configure `maxBytes` and `capacity` for the deployment.
The default caller timeout is 30 seconds. Aborting sends a best-effort CANCEL.
Timeout and local abandonment leave the remote outcome unknown.

Retries are opt-in with `retry: true`. They reuse the original bytes with
jittered exponential backoff for at most 30 seconds. The provider retains
terminal packets for at least 60 seconds after completion, assuming a 30-second
delivery lifetime. It drops conflicts and refuses new calls when full.
Duplicate protection is in memory and ends on expiry, restart or migration.
Use durable application IDs when repeated effects would be unsafe.

## JavaScript values

Use `encode(schema, type, value, options)` and `decode(schema, type, bytes, options)`.
Pass a type expression or a resolved descriptor such as `call.result`.
Use `{bounded: true}` for a result region with its own exact byte boundary.

| Firefly | JavaScript |
|---|---|
| Unit, Optional | `undefined`, `null` or `{some: value}` |
| Fixed integers through 32 bits | number |
| Wider integers, VarInt, VarUInt, constant arguments | bigint |
| Floats | number or `{bits: Uint8Array}` with `floatBits: true` for lossless decoding |
| Bytes, IPv6Address, UUID | Uint8Array |
| Struct, inline record | Object keyed by field name |
| List, Array, Set, Map | Array, Array, Set, Map |
| Enum | Numeric tag |
| Variant, Result | `{tag, value}` or `{tag, unknown: bytes}` for an unknown open arm |
| TypeId | Type descriptor, resolved separately with `schema.fromId` |
| Any | `{type, value}` with an explicit `trustAny(type)` policy |

Compile trusted schema sources. The decoder limits each input to 16 MiB,
64 levels and a shared budget of one million visits and collection entries.
Byte slices can share storage with the input. Unknown record suffixes are
skipped and will be lost on re-encoding. Resource references require
`addressOf(value, type)` and `resolveAddress(bytes, type)` routing hooks.
Reader and Writer values are single-use transfers scoped to an admitted peer.

## Typed streams

The [stream module](src/streams/index.js) implements a provisional reliable,
ordered profile of [GPE-001](../specs/GPE-001-firefly-typed-streams.md).
Use the IDL's directional `Reader[T]` and `Writer[T]` types. A producer can
offer a reader in the result of `Log[u64].Follow` as follows.

```js
function follow(streams, offset) {
    const {local: writer, transfer} = streams.offer('Reader[u64]')
    async function produce() {
        for (let i = offset; i < offset + 3n; i++) await writer.write(i)
        await writer.close()
    }
    produce().catch(() => writer.reset())
    return transfer
}
```

Return the token before waiting for a write. The consumer must receive the
descriptor and request an item before the first write can finish. On the caller
side use the same schema and authenticated peer identity as the RPC binding.

```js
const op = await schema.call('Log[u64]', 'Follow')
const reader = await caller.invoke(destination, op, {offset: 10n}, {peer})
for await (const number of reader) console.log(number) // 10n, 11n, 12n
```

Offering `Writer[Bytes]` instead leaves the local side with a reader. Exiting a
reader loop early cancels its stream. Use `reader.cancel()` or `writer.reset()`
for explicit termination. A single endpoint permits one outstanding read or
write. Await each operation. Each reader request grants one complete item of
credit, including a zero-byte Unit. Independent streams share a channel.

### Binding and ownership

- Supply an already authenticated, confidential and authorized ordered channel.
  For libp2p, negotiate the provisional `/firefly/stream/1.0.0` protocol separately
  from Glow packet delivery. Call `bindLibp2p(stream, {schema, peer})` on each side.
  It returns `{session, done}` and expects an async iterable with `send`, `onDrain`
  and `abort`. The host owns peer admission, bandwidth limits and channel closure.
- For a message channel use `createSession({schema, peer, send})`, deliver whole
  frames in order to `session.receive(bytes)`, and call `session.disconnect()`
  on loss. The [browser example](idl.html) uses a trusted in-memory pair.
- Pass `streams: session` to the RPC caller and provider. Use one binding per
  admitted peer. The expected RPC responder and the provider's verified caller
  principal must each match their respective session peer. Establish capability
  before using stream methods. Ordinary RPC remains independent of streams.
- An offer authorizes one attachment on that channel. Authorization hooks may
  inspect staged arguments but must defer consumption until invocation.
  RPC validates and authorizes before opening input handles. Duplicate RPC
  requests reuse the cached descriptor. Unattached offers expire even if the
  descriptor was skipped, denied or lost. Expired descriptors cannot reopen.
- Arguments and results may contain nested endpoint fields. Notifications, Any
  payloads and stream items cannot transfer live endpoints. Delegation, replay
  across sessions, lossy delivery and reconnection are outside this profile.

### Provisional framing and limits

A descriptor is a binary draft frame containing a random 16-byte channel-scoped
ID, policy byte 1, shortest VarUInt item limit and the canonical **endpoint**
TypeId. Both ends must agree on role, type, policy and limit. Keep descriptor
bytes private. Stream frames have one kind byte, the 16-byte ID and the body.
The libp2p binding prefixes each complete frame with its shortest VarUInt length.

| Kind | Body or effect |
|---|---|
| 1 OPEN | Descriptor bytes after the ID |
| 2 ACCEPT | Attachment succeeded |
| 3 CREDIT | Permission for one item up to the configured limit |
| 4 DATA | Exactly one bounded Firefly value |
| 5 FIN | Ordered completion |
| 6 RESET | Reject attachment or abort stream |
| 7 CANCEL | Reader abandoned stream |

Only OPEN and DATA carry bodies. Defaults are 64 simultaneous streams per
session, 65,536 encoded bytes per item, a 30-second attachment deadline and
a 120-second idle timeout. Configure `capacity`, `limit`, `ttl` and `idle`
respectively, with times in milliseconds. Delivery requires a live channel.
A successful write means the transport accepted the item. It gives no durable
processing guarantee. Transport loss aborts outstanding operations.
