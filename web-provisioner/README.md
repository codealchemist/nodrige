# web-provisioner

Reference provisioning client for [`docs/PROVISIONING_PROTOCOL_V2.md`](../docs/PROVISIONING_PROTOCOL_V2.md): scans the device's on-screen QR code with the camera, derives session keys, and drives the AES-GCM-encrypted BLE handshake over Web Bluetooth — no vendor SDK, no protobuf, zero runtime npm dependencies.

## When you need it

Only to set up a panel: a new one, or one after **Reset Wi-Fi/MQTT** or a
factory reset (it shows a QR code instead of the menu). A provisioned panel
doesn't need it; everything else runs without it. The other way to set up a
panel is the [BLE Gateway Agent](../ble-gateway-agent/), which runs the same
handshake from the Core's machine.

## What's verified vs. not

- **Verified:**
  - The crypto and framing core (`src/protocol.js`): HKDF-SHA256 key
    derivation, AES-256-GCM frames, replay rejection, tamper detection, and
    fragmentation/reassembly, checked against the protocol doc's §10 test
    vectors plus extra replay, tamper and fragmentation cases. Run `npm test`.
  - It speaks the same protocol as the firmware (`esp32-c6-control`
    `poc/src/provisioning.cpp`) and the gateway agent: the same BLE service and
    characteristic UUIDs, the `PROV_xxxxxx` device name, both QR formats
    (JSON and the compact `P2:<mac>:<token>` the firmware shows), and the same
    message sequence.
  - The handshake itself works on a real panel: the gateway agent provisioned
    one with it, and the Core gives this page the same panel identity and
    MQTT login (`ble-wifi` strategy, `mintDeviceIdentity`).
- **Not yet verified on a real panel:** this page's own Web Bluetooth
  transport (`src/ble.js`) and end-to-end flow (`src/app.js`). Panels so far
  were set up with the gateway agent. Expect the first real run to be the
  test, and keep the gateway agent as the fallback.

## Running it

It's off by default. Start it with everything else from the repo root
(`nodrige/`), where plain `npm run dev` leaves it out:

```bash
npm run dev:provision
```

or on its own (the Core must be running):

```bash
npm run serve
```

It serves over **HTTPS** with a self-signed certificate (made on first run,
in `certs/`, git-ignored), on port 8080 and every interface:

```
[web-provisioner]   https://localhost:8080  (this machine)
[web-provisioner]   https://192.168.0.70:8080  (same network, e.g. a phone)
```

Web Bluetooth and the camera need a secure context, and HTTPS gives one on any
address once the browser accepts the certificate. Use **Chrome** (desktop or
Android): Safari and iOS have no Web Bluetooth.

1. Open the URL and accept the certificate warning once.
2. Open the Core's address in the same browser, `https://<same host>:7000`,
   and accept its certificate too, or the page's calls to it fail.
3. Fill in the page:
   1. **Core connection:** the Core's URL (filled in from the page's own
      address) and the `DEV_BEARER_TOKEN` from `core-server-poc/.env`.
   2. **Wi-Fi:** the network the panel should join (2.4 GHz). The page can
      remember it on this device, encrypted in the browser's storage.
   3. **QR code:** scan the panel's screen with the camera (Chrome's
      `BarcodeDetector`), or paste its text.
   4. **Start provisioning:** runs the sequence in
      `docs/PROVISIONING_PROTOCOL_V2.md` §9. The panel joins Wi-Fi, tests its
      MQTT login and shows its menu.

## Running on a phone

A phone is the handiest: you scan the panel's QR code and stay in Bluetooth
range. Open the LAN URL the server printed (`https://<machine's IP>:8080`) in
Chrome on Android, on the same Wi-Fi as the Core, and do steps 1–3 above.
Both certificates are per address, so if the machine's IP changes, accept them
again (and delete `certs/` if the server's own certificate no longer covers
the new IP).

## How it maps to the Core

This app plays the human-driven companion-app role for the `ble-wifi` provisioning strategy ([`core-server-poc`](../core-server-poc/), [Ch. 4, §4.3.1](../docs/04-device-provisioning.md#431-flow-ble-wifi-app-driven)): it calls `POST /provisioning/sessions` to get a `deviceId` + `mqttConfigPayload` *before* touching BLE, sends that payload to the device once Wi-Fi is confirmed, and calls `POST /provisioning/sessions/:id/payload` to confirm the outcome once MQTT reports connected (or failed).

## Project layout

```
src/
├── protocol.js   # pure crypto/framing core — isomorphic (Web Crypto API + TextEncoder only)
├── ble.js        # Web Bluetooth transport (connect, fragment/send, reassemble/receive)
├── qrScan.js     # camera QR scan via BarcodeDetector, with manual-paste as the fallback path
├── coreClient.js # HTTP client for the Core's provisioning API
├── wifiCredsStore.js # remembers the Wi-Fi details, encrypted, on this device
├── app.js        # orchestrates the full sequence — DOM-independent, so it's testable in isolation
└── main.js       # DOM wiring for index.html only; no protocol logic lives here
test/
└── protocol.test.mjs   # run with `npm test` — checks against the protocol doc's §10 vectors
scripts/
├── serve.mjs     # zero-dependency HTTPS static file server
└── devCert.mjs   # self-signed certificate for it (certs/, per machine)
```

## Known limitations

- **MTU is not queryable.** Web Bluetooth gives the page no way to read the negotiated ATT MTU (unlike the native Android/iOS SDKs), so `fragmentFrame` defaults to a conservative 19-byte payload per fragment. This works everywhere but is chattier than necessary on stacks that negotiate a larger MTU — safe to tune up once the actual negotiated size is known for a target platform.
- **No BLE bonding.** Per protocol §3, this is deliberate — all confidentiality comes from the application-layer AES-GCM, not the link layer.
- **iOS and Safari:** no Web Bluetooth. Use Chrome on Android or a desktop,
  or the gateway agent.
