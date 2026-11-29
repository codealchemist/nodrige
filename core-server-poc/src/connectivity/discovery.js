// Broker discovery: advertises the MQTT broker on the local network over
// mDNS (Bonjour), as service type "_nodrige-mqtt._tcp", so panels can find it
// when the address they were provisioned with stops answering (the Mac got a
// new IP from the router, for example). Panels only look it up as a fallback;
// the saved address is always tried first.
//
// Only advertised when the broker runs on this machine (MQTT_URL points at
// localhost or one of this machine's LAN addresses): the advertisement names
// this host, so it would be wrong for a broker elsewhere.
//
// TXT record: v=1 (format), tls=0|1 (mqtts). Nothing secret.
//
// Anyone on the network can advertise the same service type, and a panel
// trusts the answer. Until MQTT runs over TLS with the Core's certificate
// pinned on the panel, keep that in mind for networks you don't control.
import os from "node:os";
import { Bonjour } from "bonjour-service";
import { lanAddresses } from "../devCert.js";

export const SERVICE_TYPE = "nodrige-mqtt";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function advertiseBroker(mqttUrl, log = console) {
  let url;
  try {
    url = new URL(mqttUrl);
  } catch {
    log.warn(`[discovery] MQTT_URL "${mqttUrl}" isn't a URL - not advertising the broker`);
    return () => {};
  }
  const local = LOOPBACK.has(url.hostname) || lanAddresses().includes(url.hostname);
  if (!local) {
    log.log(`[discovery] broker is on ${url.hostname}, not this machine - not advertising it`);
    return () => {};
  }
  const tls = url.protocol === "mqtts:";
  const port = Number(url.port) || (tls ? 8883 : 1883);

  // On macOS, a terminal app without Local Network permission can't send
  // multicast: every packet fails with EHOSTUNREACH. Say so once, with the
  // fix, instead of logging each failed packet.
  const seen = new Set();
  const onError = (err) => {
    const code = err?.code ?? "";
    if (seen.has(code)) return;
    seen.add(code);
    if (code === "EHOSTUNREACH" || code === "EPERM") {
      log.warn(
        `[discovery] can't send mDNS (${code}): panels won't find the broker if its address changes. ` +
          `On macOS, allow the app running the Core (iTerm, Terminal, VS Code...) in ` +
          `System Settings > Privacy & Security > Local Network, then restart it.`
      );
    } else {
      log.warn(`[discovery] mDNS error: ${err?.message ?? err}`);
    }
  };
  const bonjour = new Bonjour({}, onError);
  const name = `nodrige on ${os.hostname().replace(/\.local$/, "")}`;
  const service = bonjour.publish({ name, type: SERVICE_TYPE, protocol: "tcp", port, txt: { v: "1", tls: tls ? "1" : "0" } });
  service.on("up", () => log.log(`[discovery] advertising the broker (port ${port}) as _${SERVICE_TYPE}._tcp`));
  service.on("error", (err) => log.warn(`[discovery] couldn't advertise the broker: ${err?.message ?? err}`));

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    // Says goodbye on the network so panels don't keep a stale answer.
    bonjour.unpublishAll(() => bonjour.destroy());
  };
  return stop;
}
