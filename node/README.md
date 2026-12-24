# Glow node and browser shell

The browser and Node.js share [the node core](src/core.js), [link admission](src/link.js)
and the [Firefly runtime](../firefly/). The shell discovers a Node.js journal,
appends a string with RPC, then reads a snapshot using a typed stream.

## Run locally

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
private and stable. The journal and directory are in memory. Restarting clears
the journal.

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
  The browser owns `fd00:2::/64`. Both runtimes can publish and call resources.
  The demo accepts 1,024 entries of up to 512 UTF-16 code units each.
  `Follow(offset)` ends at the current snapshot boundary.
- The [link draft](../specs/glow-link-and-transport-architecture.md) leaves the
  admission and registry codecs open. This implementation uses a provisional
  same-origin POST to issue a single-use upgrade ticket and a separate random
  binding value, valid for eight seconds. Only the ticket travels in the path.
  Both sides sign the protocol, binding, ordered challenges, NodeIds, roles,
  namespaces, size limits and control payloads using Ed25519. The browser
  relies on the HTTPS origin for initial server key discovery. This profile
  has not had an independent security review.
- Each `glow.link.v1` binary message contains one record of at most 65,575 bytes.
  Control classes 1–3 carry compact UTF-8 JSON arrays for admission, heartbeat
  and signed direct-origin directory snapshots. Both peers verify acceptance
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
  in-memory RPC duplicate cache. There is no transit routing, persistent
  registry replication, stream resumption or compatibility with Phase 1 TLS
  peers. The shell currently understands the journal interface only.
