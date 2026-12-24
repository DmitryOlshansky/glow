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
node idl.js freeze storage.firefly
node idl.js compare storage.firefly storage.firefly
python3 -m http.server 8765 --bind 127.0.0.1
```

Open [the browser smoke test](http://127.0.0.1:8765/idl.html) to verify the
LogFactory example and an in-memory RPC round trip. Web Crypto requires localhost or a secure context.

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
  Return application Result values normally. Endpoint-bearing calls are unsupported.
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
Reader and Writer appear in signatures but live transfer is unsupported.
