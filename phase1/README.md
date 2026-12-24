# Glow registry node, Phase 1

Run on Node.js 24.12 or newer with OpenSSL available for the integration tests. The node uses built-in TypeScript stripping, SQLite, TLS and HTTP. From this directory, run `npm test` or `node --test test/*.test.ts`. No package installation is needed.

## Run a node

Create a private directory for the database and credentials. Initialize each node separately, recording the public identity printed by each command.

```sh
mkdir -m 700 state
node src/main.ts init state/a.db fd00:1::/64
node src/main.ts init state/b.db fd00:2::/64
```

Supply a TLS server certificate whose subject alternative name covers its advertised host, its PEM private key, and the CA trusted for outgoing connections. For a local development cluster, this command produces a loopback certificate. Both processes can use this development certificate because their Ed25519 overlay identities are generated separately.

```sh
openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj /CN=localhost \
  -addext subjectAltName=IP:127.0.0.1 -keyout state/tls.key -out state/tls.pem
```

Save the following as `state/a.json`, substituting B's public identity. Paths resolve from the working directory.

```json
{
  "db": "state/a.db",
  "prefix": "fd00:1::/64",
  "key": "state/tls.key",
  "cert": "state/tls.pem",
  "ca": "state/tls.pem",
  "allow": ["PUBLIC_IDENTITY_OF_B"],
  "peerHost": "127.0.0.1",
  "port": 5051,
  "httpPort": 8051,
  "peers": ["tls://127.0.0.1:5052"],
  "interval": 500,
  "retention": 256
}
```

For B use its database and prefix, ports 5052 and 8052, A's identity in the allowlist, and an empty peers array. Start each process in its own terminal. One outbound connection serves requests in both directions.

```sh
node src/main.ts state/a.json
node src/main.ts state/b.json
```

```sh
curl -sS -X POST http://127.0.0.1:8051/v1/resources -d '{"type":"example","tags":["demo"]}'
curl -sS http://127.0.0.1:8052/v1/registry
```

The development HTTP listener binds to IPv4 loopback. A local user with access to this listener can manage the node. GET endpoints include `/v1/node`, `/v1/peers`, `/v1/registry`, `/v1/events?after=0` and `/v1/sync`. POST creates resources, connects peers with `{"endpoint":"tls://host:port"}` at `/v1/peers/connect`, and readdresses with `{"prefix":"fd00:3::/64"}` at `/v1/node/readdress`. PATCH and DELETE address local records at `/v1/resources/{id}`. Omit the configured peer port to start a listener later via POST `/v1/peers/listen` with `{"port":5051}`. Runtime connect targets retry until process exit. Put persistent targets in the configuration.

## Implementation decisions

- **Persistence.** A versioned SQLite database contains the identity, counters, claims, records, vector and retained local events. Every authoritative mutation commits under one immediate transaction. The database uses WAL and full synchronous commits. Treat its private key and WAL as private state. Ordinary restarts use the same database. After database loss, initialize a fresh identity at an unreserved prefix and distribute the new public key.
- **Addressing.** Canonical IPv6 /64 plus a monotonic resource ID. Readdress updates active addresses atomically, keeps IDs and tombstones, emits one ordered registry event, and advances a separate claim generation. Latest signed claims travel in heartbeats through intermediate peers. A higher generation withdraws the previous reservation. Disconnection has no effect on ownership. A conflicting admission returns the known owner and prefix. Concurrent claims in disconnected partitions can require operator readdressing.
- **IDL.** The node reads `registry.firefly` at startup. Peer protocol version 5 uses opaque 24-byte RPC call IDs and embeds each claim directly before its 64-byte signature. The generic peer response carries a call ID and encoded result bytes. Registry methods return owner-signed pages and chunks. Version 5 supports aliases, positional structs, dynamic arrays, fixed byte arrays and explicit method numbers per protocol. Keep retired IDs reserved. Changing a positional layout requires a protocol version change. UTF-8 strings and dynamic arrays have unsigned length prefixes. Unsigned integers use canonical base-128 varints and signed 64-bit integers use ZigZag. The codec supports bigint. Local counters currently operate within JavaScript's safe integer range. Inheritance and resource catalog tooling are outside the implemented subset.
- **Admission and routing.** The native transport frames Firefly messages with a four-byte big-endian size and one-byte Peer method ID over TLS 1.3. Each side signs its claim and a hello bound to the TLS exporter. Immediate peer keys must be allowlisted. A deterministic exporter ordering resolves duplicate sessions. Heartbeats advertise the applied vector separately from reachable paths. Requests use the shortest advertised path to the owner, a hop limit of 16, unique IDs, and bounded reverse-path state. A peer can delay or drop traffic. Only origin-signed results can update that origin's registry.
- **Replication.** New replicas fetch an owner checkpoint. Existing replicas fetch up to eight contiguous events per request. A history gap triggers a fresh checkpoint. Each signed result binds owner, request ID, method and result bytes. Snapshot chunks also bind a checkpoint ID, revision, total size, offset and SHA-256 digest. The receiver verifies the complete checkpoint before replacing an origin's view in one transaction. Subsequent exchanges catch up concurrent writes. An expired checkpoint or another compaction gap causes a retry.
- **Browser boundary.** The Firefly codec, address rules and sync engine use standard JavaScript, Uint8Array and Web Crypto. The sync engine accepts an asynchronous storage adapter and RPC callback. A browser adapter can implement checkpoint reads, contiguous event application and snapshot installation as IndexedDB transactions. Native sockets, session binding, filesystem identity access, and SQLite stay in the Node implementation. A browser needs its own authenticated link binding.
- **Prototype limits.** Whole signed-claim summaries fit within a 1 MiB link frame. Checkpoints fit in 32 MiB and up to 100,000 rows, travel in 64 KiB chunks, and remain in memory for up to 30 seconds with eight cached checkpoints. Full claim gossip and path advertisements target small clusters. Deleted records remain as tombstones. Routes and outstanding requests are ephemeral. Native provider routing is available in [Phase 2](../phase2/README.md). Lifecycle execution is deferred.

## Validation

The process harness creates isolated temporary databases and certificates, launches a three-node chain, kills and restarts processes, drops a middle link, exceeds event retention, and checks exact registry equality after recovery. It tests a fourth identity for conflict and admission cases. Each convergence wait has a seven-second deadline with a 70 ms heartbeat. Additional tests exercise a seeded mutation schedule, signed handshake replay across session bindings, canonical codec vectors, reordered pages, stale snapshots, mid-transfer writes and process death inside three transaction types. The CI workflow runs the same suite on Linux.
