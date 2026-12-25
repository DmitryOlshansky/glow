# Use Blender Screen from another machine

The Mac runs Blender, captures its window and owns the Screen. Another
Glow node can introduce the Mac to its browser. The browser then opens a
direct WebSocket to the Mac for video and input. Both machines need a
route to the Mac, for example on a private LAN or VPN. There is no relay.

Use the same checkout on both Glow servers. Run commands from `node/`.
Complete the [local setup](README.md#run-the-local-browser-demo) first.
The ordinary `npm run screen` command stays on loopback. Keep its private
link local.

## Quick pairing for a direct browser

On the Mac, stop any running Screen host. Use the Mac’s reachable LAN or VPN
IPv4 address or DNS name. Replace `192.168.1.20` below. The default port is
9443. To pick a different port, use an address like `mac.local:9445`.

### Prepare TLS once

If you already have a trusted certificate for that name, skip generation
and run the following command. The profile saves the absolute paths.

```sh
TLS_CERT=/path/to/fullchain.pem TLS_KEY=/path/to/private-key.pem npm run screen:pair -- mac.local
```

Otherwise, with OpenSSL available on the Mac, run

```sh
npm run screen:pair -- 192.168.1.20 --prepare
```

This step creates a dedicated certificate issuer, issues a server
certificate valid for 180 days and deletes the temporary signing key.
It opens no listener. Transfer **only** the printed `glow-ca.pem` to the
browser machine via a trusted channel. Before trusting it, compare its
SHA-256 certificate fingerprint to the value shown on the Mac. With OpenSSL
you can read the certificate fingerprint on the receiving computer using

```sh
openssl x509 -in glow-ca.pem -noout -fingerprint -sha256
```

Add the verified public issuer to the browser’s trusted authorities using
your device’s certificate management settings. Prefer a dedicated browser
profile if supported. Trust settings are never changed by Glow. Keep
`server.key`, the Glow identity file and the rest of the profile private.
If the browser shows a certificate warning, check the address, fingerprint,
trust and expiry before proceeding.

### Approve the browser

1. After `--prepare`, run `npm run screen:pair`. If you supplied an existing
   certificate above, the pairing window is already open. You can also omit
   `--prepare` on first run to generate TLS and begin pairing immediately.
2. Open the printed HTTPS URL in the target browser. Enter its **eight-digit
   code** in the Mac terminal. Only use a code displayed on the intended
   device. The browser proves possession of its origin-specific Glow key.
   The terminal approves one key and closes the listener. Pairing expires
   after five minutes or five incorrect terminal entries. To retry, run
   `npm run screen:pair` again.
3. Start Blender on the Mac with one of these commands, then reload the
   same URL in the same browser profile.

   ```sh
   npm run screen -- --network
   npm run screen -- --network --control
   ```

   The first command is view-only. The second permits **Take control**.
   Pairing itself grants no keyboard or mouse control. Ctrl+C on the Mac
   ends the running session. See the [control guide](README.md#navigation-and-keyboard).

### Manage the saved pairing

- `npm run screen:pair -- --status` prints the origin, public browser key,
  certificate expiry and generated issuer fingerprint when applicable.
- To change browsers, stop the running host, run
  `npm run screen:pair -- --forget`, then `npm run screen:pair`. Forgetting
  removes the saved browser authorization for future starts. It keeps TLS
  files and has no effect on a running host or manually supplied pins.
- To change a generated certificate, forget the browser first and run
  `npm run screen:pair -- --renew --prepare`. Supply a new address if it
  changed. Verify and trust the new issuer, remove the retired trust entry
  on the client and pair again.
- The private profile lives under `node/.glow-screen/`. Set
  `GLOW_SCREEN_HOME` consistently to use a different directory. Start with
  the manual enrollment variables below unset when using the saved profile.
  Use manual enrollment for a browser served by another Glow node.

## Manual enrollment for a direct browser

1. Choose a reachable address and a DNS name for the Mac. Use a certificate
   whose name matches the HTTPS origin and whose issuer the clients trust.
   Supply the certificate chain and its private key on the Mac. Replace
   these example values with your own.

   ```sh
   export HOST=192.168.1.20
   export GLOW_ORIGIN=https://blender.example.net:9443
   export TLS_CERT=/path/to/fullchain.pem
   export TLS_KEY=/path/to/private-key.pem
   npm run screen -- --enroll
   ```

   The listener uses the origin's port unless `PORT` overrides it. Use a
   dedicated origin and no trailing slash. Enrollment starts neither Blender
   nor capture and admits no browser links.

2. Open `https://blender.example.net:9443/#identity` on the second machine
   in the browser profile you will use. Verify the displayed public NodeId
   on the Mac via a trusted channel. Stop enrollment with Ctrl+C.

3. In the same Mac terminal, set the verified 64-character lowercase hex
   public key and launch the host.

   ```sh
   export BROWSER_ID='<verified browser public NodeId>'
   npm run screen -- --network --control
   ```

   Use `npm run screen -- --network` for view-only access. The host requires
   TLS 1.3 and authenticates the pinned browser via Glow's signed handshake.
   No local launch token is sent to another machine.

4. Open the **base HTTPS origin** in a new tab in that same browser profile.
   Check the host shown above the viewer and the full key under **Node
   identities**. Choose **Take control** and click the cube. See the
   [navigation guide](README.md#navigation-and-keyboard).

The Mac terminal logs viewers and control changes. Ctrl+C ends the session
and closes the disposable Blender instance. Grant control only to a trusted
operator. Blender runs with the Mac user's file access. Restrict connectivity
to the intended private network. Keep private keys off other machines.

## Discover the Screen through another Glow node

For this topology the browser opens the primary node's shell. Use **that
origin's** browser NodeId on both servers. Browser identities are specific
to the origin and browser profile. Open `/#identity` on the primary to read
its public key. If the primary is new, the same `--enroll` command can run
there with its own host and TLS settings via `node macos/screen.mjs --enroll`.

1. On the Mac, run `npm run screen -- --identity` to print the Screen host
   NodeId. The dedicated default key is `.glow-screen-key.json`. On the
   primary run `node src/server.js --identity`. Verify and exchange only
   the public IDs. If using `GLOW_KEY`, give each node a distinct private key
   path and keep its corresponding SQLite registry together with it.

2. On the primary, merge this example into its `GLOW_CONFIG` JSON. Preserve
   its existing prefix if already deployed. Start it with `npm start` using
   its own [HTTPS settings](../README.md#wss-configuration), including
   `PORT=8787`, `GLOW_ORIGIN=https://glow.example.net:8787` and `BROWSER_ID`.

   ```json
   {
     "prefix": "fd00:10::/64",
     "peers": [
       {
         "id": "<Screen host NodeId>",
         "prefix": "fd00:30::/64",
         "browserOrigin": "https://blender.example.net:9443"
       }
     ]
   }
   ```

3. On the Mac, save a separate `screen.json` with the primary's public ID,
   exact HTTPS origin and prefix. The Mac dials the primary. For a private
   CA, add `"caFile": "/path/to/primary-ca.pem"` to the peer entry.

   ```json
   {
     "prefix": "fd00:30::/64",
     "browserOrigins": ["https://glow.example.net:8787"],
     "peers": [
       {
         "id": "<primary NodeId>",
         "prefix": "fd00:10::/64",
         "origin": "https://glow.example.net:8787"
       }
     ]
   }
   ```

   ```sh
   export GLOW_CONFIG="$PWD/screen.json"
   export BROWSER_ID='<public NodeId from the primary browser origin>'
   npm run screen -- --network --control
   ```

4. Reload the primary shell. Look for **discovered** under Network and select
   **Blender** under Resources. The primary introduces the configured Screen
   owner after the machine link becomes active. Its browser must be able to
   reach and trust both HTTPS origins. Disconnecting the primary leaves an
   established direct Screen link running.

## Access and lifecycle

| Peer setting on the Mac | Machine access |
| --- | --- |
| No `screenAccess` | Discover the resource and schema only |
| `"screenAccess": "view"` | Open, configure and end its own video presentations |
| `"screenAccess": "control"` | Also request input when the host runs with `--control` |

Generic `invoke` grants no Screen permissions. Other machine peers can
dial the Mac by configuring its HTTPS `origin` on their side and omitting
`origin` from their entry on the Mac. Each needs a unique identity and
prefix. Reserve `fd00:2::/64` for the browser. The Mac accepts only the
configured browser identity. Changing the pin requires restarting the host.

The host supports one controller and up to four presentations. One viewer
uses the H.264 encoder at a time. Subsequent viewers can use JPEG. A fresh
Blender run gets a new resource address under the same owner. Reconnect
and select the current listing. A previous presentation cannot be resumed.
