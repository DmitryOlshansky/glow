# Glow node and browser shell

The browser and Node.js share [the node core](src/core.js), [link admission](src/link.js)
and the [Firefly runtime](../firefly/). The shell discovers resources and their Firefly definitions across connected
nodes, invokes typed RPC methods and reads streamed results.

On Apple Silicon, run `npm run screen` from this directory to [view and control a disposable Blender window](macos/README.md) in the browser shell.
Run `npm run screen:pair -- <Mac-address>` for [browser pairing and TLS setup](macos/NETWORK.md).

## Try a persistent three-node mesh

Run from the repository root with Node.js 24.9 or newer.

```sh
cd node
npm ci
export GLOW_ADMIN_TOKEN="$(openssl rand -hex 32)"
npm run mesh
```

Open [the mesh shell](http://127.0.0.1:8791/). Three Node.js processes form
a full mesh on loopback ports 8791–8793. The shell starts with one direct link
to port 8791. As the other nodes authenticate, the first node introduces them
over that link. The browser opens its own connections to both and labels
them **discovered**. All three links use the same browser identity. Select a journal by address, append a message,
then switch journals to verify that each node has its own entries.
Disconnect one node under **Network**. Only its resources disappear.
Reconnect to pick up any registry changes made while it was offline.
The header controls all links together.

**Registry sync** shows committed revisions. A disconnected authority may
appear as **waiting for origin** if another node advertises a newer revision.
Only a direct link to the owner can fetch its history or invoke its resources.

The mesh stores keys, generated configs and SQLite databases in the ignored
`.glow-mesh/` directory. Stop it with Ctrl+C and run the same command to
resume. Set `GLOW_MESH_PORT` to change the first of the three consecutive
ports. Use `GLOW_MESH_DIR` to select another private directory. The launcher
regenerates its three configuration files on each run. Keep this directory
private. Use the same token in a second terminal for the
[management API](#local-management).

## Explore Firefly resources

Select a resource by address. String journals open in the journal view and
have a **Methods** button. Other resources open directly in the explorer.
Expand **Resource identity** to check the owner and type ID. The explorer
checks the advertised type ID against the loaded definition before offering
calls. Method selection shows its declaring interface, method ID, generic
parameters, argument template and result type.

Try **Measurements** on the primary mesh node. Select **Append**, enter
`{"value":"18446744073709551615"}` and click **Invoke Append**. Choose
**Follow** with `{"offset":0}` to read the initial zero and appended value.
The launcher sets `numericLog` on this node. When enabled, startup creates
a numeric log if none exists. Both journal types keep entries in memory.

Expand **Firefly schemas** to see additional modules learned from each direct
peer. The demo browser starts with `glow.storage`. The two discovered nodes
supply [glow.keyvalue](../firefly/keyvalue.firefly) automatically.

You can also load trusted, published `.firefly`
files together with their dependencies. The shell includes `glow.storage`.
Each selection replaces the extra modules, stores them in tab session storage
and reloads the shell. The combined file limit is 1 MiB. The browser compiles
them locally. A type ID identifies the declaration and its parameters, so
use definitions from a trusted source that match the provider's version.

Arguments use JSON objects keyed by field name. Enter generic types as
Firefly expressions such as `List[String]`. Quote integers outside the safe
JavaScript range. Bytes and UUIDs use hex, resource references use IPv6 text,
maps use arrays of pairs and sets use arrays. Use `null` or `{"some":value}`
for optionals and `{"tag":number,"value":value}` for variants and results.
The template is a starting point. Check values before invoking a method,
especially one that writes data.

Readers display up to 1,024 items or 1,048,576 formatted characters. For a
returned writer, supply a JSON array of up to 1,024 items before invoking.
Changing method or resource stops the current operation. Cancellation cannot
undo a call that already reached its provider. Stream arguments, nested
endpoints and dynamic `Any` values require a custom client.

## Try typed collections

Select **Notes** on the second node. Choose **Put**, enter
`{"key":"hello","value":"world"}` and invoke it. **Get** with
`{"key":"hello"}` returns `{"some":"world"}`. An absent key returns `null`.
**Readings** on the third node accepts unsigned 64-bit values. Its **Tags**
set accepts strings and returns `false` on a duplicate **Add**.

| Resource | Methods |
| --- | --- |
| `KeyValue[K: Key, V: Storable]` | `Get`, `Put`, `Delete`, `Count`, `Keys` |
| `KeySet[K: Key]` | `Contains`, `Add`, `Delete`, `Count`, `Keys` |

Both types support **Keys** with `{}` to stream a snapshot in canonical
encoded key order. **Delete** reports whether a key existed. **Count**
returns a `u64`. Each collection holds up to 1,024 entries. Encoded keys
are limited to 4 KiB and encoded values to 32 KiB. Firefly's codec compares
byte keys by content.

To configure your own node, include a `collections` array in `GLOW_CONFIG`.

```json
{
  "collections": [
    {"name":"Settings","type":"KeyValue[String,String]"},
    {"name":"Samples","type":"KeyValue[Bytes,Optional[u64]]"},
    {"name":"Tags","type":"KeySet[String]"}
  ]
}
```

The CLI stores collection contents in the owner's SQLite database. Other
nodes synchronize registry metadata and access data by RPC. An embedded
server without a key file uses memory. On startup the server restores saved
resources and creates any missing configured name/type pairs. Removing a
configuration entry leaves existing data intact. Deleting a resource via
the admin API removes its contents. Remove its configuration too if you
want to prevent recreation at restart.

## Automatic schema exchange

During admission each receiver can request `schemas-v1` in its signed proof.
After checking the proof, the sender sends one signed class 5 record with
its public Firefly sources before acceptance. Older peers can omit this
exchange. Machine links exchange definitions in both directions. Browser
links receive the server's definitions and keep local uploads private.

The receiver compiles additional modules for that route, checks resource
type IDs before invocation and discards learned definitions on disconnect.
Reconnect to pick up server changes. The node never forwards another
peer's modules. Exact local source matches are reused. Conflicting names,
invalid definitions or excessive compiler work reject the bundle while
preserving local definitions. Check **Registry sync** for rejection details.
The bundle limit is 16 modules and 48 KiB of JSON-encoded sources.

For custom collection values add `"schemaFiles": ["./reading.firefly"]`
to the configuration and use a type such as `KeyValue[String,Reading]`.
Include dependencies and keep the defining files available across restarts.
Paths are relative to the process working directory. **All admitted peers
can read these files in full**, including comments. Publish only trusted
public IDL. Embedded nodes can select exact source strings from
`schema.sources` with `createNode({schema, publicModules, ...})`. The
default for embedded nodes is an empty public list.

## Run one node

Use Node.js 24.9 or newer. The WSS test also needs OpenSSL with `-addext`.

```sh
cd node
npm ci
npm test
npm start
```

Open [the shell](http://127.0.0.1:8787/) in one tab. Append a message and
select **Refresh** to read the journal again. **Disconnect** removes the route.
**Connect** performs a new admission. Unexpected closures trigger reconnection
with jittered exponential backoff. Stop the listener with Ctrl+C.

The development listener accepts plain WebSocket only on 127.0.0.1. Use this
mode only on a trusted local machine. The first browser that proves its key
claims the browser namespace until server restart. Any local process could
enroll first. To change browser profiles, stop the original tab and restart
the listener. The shell saves a non-exportable Ed25519 private key in IndexedDB
and pins the verified server identity in local storage. The server stores its
own identity in the ignored `.glow-node-key.json` file with mode 0600. Keep it
private and stable. Registry entries survive a restart. The journal messages
themselves are ephemeral. A restored journal starts with a new startup entry.

## WSS configuration

For TLS, set `TLS_CERT` and `TLS_KEY` to certificate chain and private key paths,
`GLOW_ORIGIN` to the exact HTTPS origin without a trailing slash,
and `BROWSER_ID` to the authorized browser's 64-character hexadecimal public key.
The server requires TLS 1.3. Serve a certificate the browser trusts. Set
`HOST` and `PORT` to change the listening address and `GLOW_KEY` to move the
node key. The server defaults to loopback port 8787.

Browser keys are origin-specific. To enroll a new HTTPS browser, initially use
an existing allowed public key, open the target origin, and inspect **Node
identities** even if admission is denied. Verify the browser public key out of
band, configure that key and restart. A changed server key fails closed. Verify
the replacement independently before clearing that origin's server pin.

## Direct-link prototype

- Node.js owns `fd00:1::/64` and publishes `Log[String]` at `fd00:1::1`.
  The first browser uses `fd00:2::/64`. Later profiles get separate reservations. Both runtimes can publish and call resources.
  The demo accepts 1,024 entries of up to 512 UTF-16 code units each.
  `Follow(offset)` ends at the current snapshot boundary.
- The [link draft](../specs/glow-link-and-transport-architecture.md) leaves the
  admission and registry codecs open. This implementation uses a provisional
  origin-checked POST to issue a single-use upgrade ticket and a separate random
  binding value, valid for eight seconds. Only the ticket travels in the path.
  Both sides sign the protocol, binding, ordered challenges, NodeIds, roles,
  namespaces, size limits and control payloads using Ed25519. The browser
  relies on the HTTPS origin for initial server key discovery. This profile
  has not had an independent security review.
- Each `glow.link.v1` binary message contains one record of at most 65,575 bytes.
  Control classes 1–3 carry compact UTF-8 JSON arrays for admission, heartbeat
  and signed registry stream operations. Class 4 carries signed introductions
  on browser links that requested discovery. Class 5 carries signed schema
  bundles during admission. Both peers verify acceptance
  before routing. Heartbeats run every ten seconds. Links become suspect at
  30 seconds and close at 60. The receiver tracks each origin separately and
  validates the complete snapshot before updating its directory.
- IPv6 records retain their version nibble and UDP checksum. Only direct,
  source-checked local traffic is accepted. RPC uses logical port 5050.
  This prototype reserves logical port 5051 for ordered stream frames over
  the same live WebSocket, with a 60,000-byte item limit. This profile relies
  on WebSocket ordering. Do not send these frames over raw UDP.
- One active path per namespace is supported. Loss removes the route, aborts
  pending calls and fails live streams. Reconnection preserves the provider's
  in-memory RPC duplicate cache. There is no transit routing,
  live stream resumption or compatibility with Phase 1 TLS peers.

## Local management

The development HTTP API requires a loopback connection and the exact bearer
token from `GLOW_ADMIN_TOKEN`. Leaving it unset disables administration. Peer
admission alone grants no administrative permissions. Keep the token out of
browser storage and peer configurations.

```sh
base=http://127.0.0.1:8791/admin
auth="Authorization: Bearer $GLOW_ADMIN_TOKEN"
curl -fsS -H "$auth" "$base/registry"
curl -fsS -H "$auth" -H 'Content-Type: application/json' \
  -d '{"name":"Build notes"}' "$base/resources"
```

Use the returned host number for subsequent changes. Inspect the other two
nodes with the same GET on ports 8792 and 8793. Compare the same owner across
responses after the next heartbeat. Each node has its own revision sequence.

| Method and path under /admin | Effect |
|---|---|
| GET /registry | Local identity, revision vector, per-origin records, claim generations, lag, in-progress transfers, events, history floor and dialer status |
| POST /resources | Create a local Log[String] from a JSON name |
| PATCH /resources/{host} | Rename the resource from a JSON name |
| DELETE /resources/{host} | Withdraw the resource and retire its address |
| DELETE /peers/{NodeId} | Pause a configured outgoing connection until restarted |
| POST /peers/{NodeId} | Resume that outgoing connection |

## Configure independent nodes

Choose a separate private key path per process with `GLOW_KEY`. Run
`node src/server.js --identity` to initialize it and print its NodeId. Verify
the IDs independently. Set `GLOW_CONFIG` to a JSON file for each node. Example
for a loopback dialer, replacing the placeholder with the peer's public key:

```json
{
  "prefix": "fd00:30::/64",
  "port": 8793,
  "browser": false,
  "retention": 256,
  "peers": [
    {"id": "<64 hex characters>", "prefix": "fd00:10::/64", "origin": "http://127.0.0.1:8791"}
  ]
}
```

Configure the reverse admission entry with the dialer's ID and prefix,
omitting its origin. Set an origin on only one side of each pair. The dialer
reconnects with jittered backoff and verifies both the identity and namespace.
Only loopback supports HTTP. For WSS set the peer's HTTPS origin and trust its
certificate. Set `invoke` to true on a peer entry only if that peer may also
read and append to journals and read, change or delete collection entries.

### Connect one browser to several nodes

Enable `browser` on each listener. To introduce a machine peer dynamically,
add `browserOrigin` to its entry in the primary node's `peers` array.
For example, the following primary accepts a machine link from node two
and can introduce that node to its browser.

```json
{
  "prefix": "fd00:10::/64",
  "port": 8791,
  "peers": [
    {"id": "<node two public key>", "prefix": "fd00:20::/64", "browserOrigin": "http://127.0.0.1:8792"}
  ]
}
```

Configure node two to dial the primary using its machine `peers` entry.
The shell requests discovery with `Glow-Discover: 1` during same-origin
admission. The primary sends a session-bound signed `[id,prefix,origin]`
once per eligible neighbor per browser connection, including later joins.
Only the primary can introduce peers. The shell checks each destination
against the exact origins in the manifest and the page's connection policy.
It verifies the introduced key and prefix during direct admission before
using the route. Up to 32 introductions are configured per primary.

Introduced links retry independently even if the primary goes offline.
Duplicate introductions cannot override a manual disconnect. Reloading
starts fresh discovery. Changes to the configured origins require a reload.

For a fixed connection independent of machine connectivity, add a
`browserPeers` array to its configuration. Include only the additional nodes.
For example, the shell on port 8791 can connect to a second listener with

```json
{
  "browserPeers": [
    {"id": "<64 hex characters>", "prefix": "fd00:20::/64", "origin": "http://127.0.0.1:8792"}
  ]
}
```

On the second listener, set `"browserOrigins": ["http://127.0.0.1:8791"]`.
Use exact origins without trailing slashes. For HTTPS use trusted HTTPS
origins throughout and set the same authorized shell browser ID on each
listener. Open only the primary shell, since each origin keeps its own key.

At page load the shell reads `/browser-peers` from its own origin. This
manifest supplies the browser namespace and each static target's origin,
public key and prefix. It also lists allowed discovery origins. Machine peer settings stay separate. Registry advertisements
cannot add dial targets. Reload after changing the manifest. Each target
must accept the same browser namespace. A conflicting reservation returns
HTTP 409 and leaves the other links running.

Cross-origin access applies only to browser admission. The listener checks
the requesting origin again when upgrading the single-use ticket. Each
[connection](src/browser.js) authenticates the peer and retries independently.

### Durability and recovery

The [registry](src/registry.js) keeps a separate partition per origin. Node.js
uses [SQLite](src/store.js) with WAL and full synchronous commits. The CLI
stores the database beside the identity with a `.sqlite` suffix. Each atomic
partition update includes the records and cursor. The owner partition also
stores the monotonically increasing allocator and retained mutation log.
The browser caches one partition per localStorage key under the browser's
identity, subject to browser quotas and clearing. Use one tab per identity.

Stop a node before backing up its key and database together, including any
SQLite WAL files. A separate local revision checkpoint in the key file detects
a missing or older database. Startup refuses to reset an established authority.
Restore a consistent backup or provision a fresh identity. Rolling the key and
database back together cannot be detected locally from that pair alone.
A peer reporting a higher committed revision for this authority triggers
a history mismatch and rejects the link.

For an explicit prefix change, stop the owner and run
`node src/server.js --readdress fd00:40::/64` with its existing `GLOW_KEY`.
Update the owner's config and all peers' expected prefixes before restarting.
The operation rejects known conflicts, preserves host numbers and advances
both the claim generation and revision. It replaces the retained delta path
with a new snapshot boundary. Peers require fresh admission and a complete
snapshot for the new generation.

### Synchronization profile

The [sync engine](src/sync.js) implements the direct-origin rule from the
[registry draft](../specs/glow-phase1-node-and-registry-sync.md). The revised
hello carries a generation. Signed heartbeats advertise all committed
revisions. Upgrade all peers together. Earlier directory-only peers do not
understand this provisional profile.

Class 03 uses signed JSON arrays with a link-local transfer number. Open and
Begin establish a finite cut. A credit grants one batch of up to 32 items
and 48,000 bytes of item data. Each delta batch commits its contiguous
revisions before the next credit. After compaction or on first sync, sorted
snapshot chunks accumulate in bounded memory until End and Finish verify
the count and cut. An empty snapshot removes all prior rows for that origin.
A failed transfer closes the link. A new link resumes from the committed
cursor. Staged snapshots and live streams never survive a disconnect.

Limits are 64 origins, 1,024 live resources per origin, 256 retained local
changes by default, and one active WebSocket path per peer. Simultaneous
redundant paths and libp2p registry carriage remain future work.

The [cluster tests](test/cluster.test.js) run independent processes, partition
links and kill a replica. The [registry tests](test/registry.test.js) exercise
interrupted transfers, bad counts, conflicting replay and storage failures.
