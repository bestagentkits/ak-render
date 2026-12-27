# Present with a phone on a private LAN

The laptop runs the show. The phone can move through visible slides and
reveals, jump by number and start, pause or resume the rehearsal timer. The
speaker decides on the laptop whether to send the current notes.

## Prepare the room

1. Join both devices to a trusted network that allows clients to talk to one
   another. A router with no Internet uplink works. Guest Wi-Fi often isolates
   devices. Leave the venue's isolation and firewall rules in place. Use the
   laptop controls if the network does not permit this connection.
2. Find the laptop's private Wi-Fi IPv4 address. Use a certificate issued by
   your trusted local CA for **that IP address** in the IP subject alternative
   name, valid for TLS server authentication. Use the PEM certificate chain
   with the leaf first and its matching PEM key. Protect the file permissions
   and keep the key outside the deck folder. Only the laptop needs that key.
3. Have the network administrator provision the public CA certificate on the
   phone. Verify the issuing authority and fingerprint through a trusted
   channel before accepting it. An installed CA has authority beyond this
   talk. Prefer a managed device and remove any temporary trust after the
   event.
   - On iPhone, use the managed profile or install the verified CA profile in
     Settings → General → VPN & Device Management. For a manually installed
     root, check Settings → General → About → Certificate Trust Settings. Scan
     with Camera and open in Safari. Allow local network access if prompted.
   - On Android, use your managed certificate store or Settings → Security &
     privacy → More security settings → Encryption & credentials → Install a
     certificate → CA certificate. Names vary by vendor. Scan with the system
     camera and open in Chrome. Allow local network access if prompted.
   - If the browser warns about trust, hostname or validity, stop. Check the
     device clocks, IP address, issuer and full chain. Never click through a
     security warning. Where device policy disallows local CA trust, present
     from the laptop.

## Start and pair

Run this command on the presenter computer. Substitute its address and paths.

```sh
ak-render present ./decks/talk.yaml --lan 192.168.1.20 --cert ./tls/chain.pem --key ./tls/key.pem --port 8443
```

The command binds HTTPS to that private IPv4 interface and starts a separate
loopback-only console. Omit `--port` to choose a free port. The command rejects
wildcard and public addresses, hostnames, expired certificates and a certificate
without the specified IP. TLS 1.2 or later is required. No account, external QR
service or Internet connection is involved. Docs Studio stays on loopback.

1. Open the printed private `file:` launcher on the laptop. The launcher is
   single-use and removed on opening. Keep this screen private. Press **W** to
   open the audience window and move only that window to the projector.
2. Choose **Pair phone** → **Show QR code**. Scan it once within 60 seconds.
   The invitation is in the URL fragment. The controller clears it from the
   address bar and spends it immediately. A camera or another app can retain
   a scanned link, so use a trusted scanner.
3. Match all six digits on both screens before pressing **Approve phone**.
   If another device got there first or the numbers differ, press **Revoke**
   and start again. The 60 seconds include confirmation. A second phone needs
   its own invitation after the first has been revoked.
4. Close the dialog and present. The phone shows the visible slide number,
   reveal counts and elapsed and remaining time. **Next** and **Back** follow
   the laptop's reveal order. **Jump to** starts at the first step of the
   chosen slide. Start, pause and resume use the laptop clock. Reset and Save
   timing stay on the laptop.
5. To display notes, choose **Phone paired** and turn on **Share current
   speaker notes**. Only the current notes are sent. Turn it off to stop
   sharing. Someone with a paired phone can visit each slide, so share only
   when you trust them to read all visible slides' notes. Revoking cannot
   undo a copy or screenshot already made.

The session lasts at most two hours from approval. **Revoke** immediately
invalidates the phone. **Ctrl-C** stops both listeners. Closing or reloading
the private presenter requires a fresh command and a new pairing. An ordinary
`--presenter` file and a published web deck start no server.

## During an interruption

Keep the controller tab open. After a Wi-Fi interruption it requests a fresh
view before accepting another tap. The phone hides notes and disables controls
when it detects a disconnection. If a tap was in flight, check the laptop's
position before tapping again. Stale or duplicate moves are dropped. Reloading
the phone discards its in-memory key. Revoke the old connection and scan a new
code. If the laptop changes IP, restart with the new IP and matching
certificate. Local controls continue working even when the bridge stops.

For an audience-only file or a private offline presenter, use either command
without starting the bridge.

```sh
ak-render talk.yaml --out audience.html
ak-render talk.yaml --presenter --out presenter.html
```

## Verification

`tests/helpers/presenter-deck.ts` supplies three visible slides, two reveals,
notes and a hidden slide. Run `pnpm exec vitest run tests/unit/deck-phone.test.ts`
and `pnpm exec playwright test tests/browser/deck-phone.spec.ts --project chromium`.
The latter requires OpenSSL. It decodes the actual QR image and uses a
throwaway TLS certificate on loopback, a touch viewport and a simulated Wi-Fi
interruption.

**Physical iOS and Android devices, device trust provisioning and an isolated
Wi-Fi access point remain unverified.** For a hardware run, record the phone,
OS, browser and network settings. Repeat the pairing and playback steps, try a
second scan, use Airplane Mode and rejoin, revoke while connected, then try
client-isolated Wi-Fi. On an isolated network the phone must fail to connect
and the local keys must still work. Do not include live QR codes, access keys
or private notes in evidence.
