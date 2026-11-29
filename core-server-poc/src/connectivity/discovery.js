// Broker discovery: answers panels that are looking for the broker.
//
// A panel saves the broker address it was provisioned with. When that stops
// answering (the machine got a new IP from the router, for example), the
// panel broadcasts a question on UDP port 47883:
//   { "nodrige": "where", "v": 1, "id": "<device id>" }
// and this answers the sender directly:
//   { "nodrige": "here", "v": 1, "mqtt": { "port": 1883, "tls": false } }
// The panel takes the broker's address from where the answer came from, so
// nothing here needs to know its own IP or hostname.
//
// If nobody answers, the panel falls back to scanning its subnet for the
// broker's port (firmware net.cpp), which needs nothing from this side. That
// covers macOS, where a program run from a terminal app without Local
// Network permission may not be allowed to send the answer.
//
// Only answers when the broker runs on this machine (MQTT_URL on localhost or
// one of its LAN addresses): the panel connects to whoever answered.
//
// Anyone on the network can answer the same question, and a panel trusts the
// answer. Until MQTT runs over TLS with the Core's certificate pinned on the
// panel, keep that in mind for networks you don't control.
import dgram from "node:dgram";
import { lanAddresses } from "../devCert.js";

export const DISCOVERY_PORT = 47883;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function answerDiscovery(mqttUrl, log = console) {
  let url;
  try {
    url = new URL(mqttUrl);
  } catch {
    log.warn(`[discovery] MQTT_URL "${mqttUrl}" isn't a URL - not answering panels`);
    return () => {};
  }
  const local = LOOPBACK.has(url.hostname) || lanAddresses().includes(url.hostname);
  if (!local) {
    log.log(`[discovery] broker is on ${url.hostname}, not this machine - not answering panels`);
    return () => {};
  }
  const tls = url.protocol === "mqtts:";
  const port = Number(url.port) || (tls ? 8883 : 1883);
  const answer = Buffer.from(JSON.stringify({ nodrige: "here", v: 1, mqtt: { port, tls } }));

  const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
  // Errors sending the answer: once per kind, with the macOS fix when it's
  // the Local Network block.
  const seen = new Set();
  const onError = (err) => {
    const code = err?.code ?? "";
    if (seen.has(code)) return;
    seen.add(code);
    if (code === "EHOSTUNREACH" || code === "EPERM") {
      log.warn(
        `[discovery] can't answer panels (${code}); they'll find the broker by scanning instead (slower). ` +
          `On macOS, allow the app running the Core (iTerm, Terminal, VS Code...) in ` +
          `System Settings > Privacy & Security > Local Network, then restart it.`
      );
    } else {
      log.warn(`[discovery] ${err?.message ?? err}`);
    }
  };
  sock.on("error", onError);
  sock.on("message", (msg, from) => {
    let q;
    try {
      q = JSON.parse(msg.toString("utf8"));
    } catch {
      return;
    }
    if (q?.nodrige !== "where") return;
    const who = typeof q.id === "string" ? q.id.slice(0, 64) : "a panel";
    sock.send(answer, from.port, from.address, (err) => {
      if (err) return onError(err);
      log.log(`[discovery] ${who} asked for the broker from ${from.address} - answered`);
    });
  });
  sock.bind(DISCOVERY_PORT, () => log.log(`[discovery] answering panels looking for the broker (udp ${DISCOVERY_PORT})`));

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    sock.close();
  };
}
