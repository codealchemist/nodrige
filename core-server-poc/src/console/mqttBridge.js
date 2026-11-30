// MQTT for the browser: the web console connects to wss://<core>/mqtt, on
// the Core's own HTTPS port and certificate, and this pipes the WebSocket
// straight through to the broker's TCP port. MQTT over WebSocket is the same
// byte stream in binary frames, so no translation is needed; the broker
// enforces what the console may do (read-only `console` login, see
// scripts/dev-broker.js).
//
// Browsers can't set headers on a WebSocket, so the console can't send its
// bearer token the usual way, and a token in the URL ends up in proxy and
// server logs. Instead it asks POST /console/ticket (with the bearer header)
// for a ticket and connects to /mqtt?ticket=<ticket>. A ticket works once and
// only for TICKET_TTL_MS, so a logged URL is useless to anyone reading it.
import crypto from "node:crypto";
import net from "node:net";
import { WebSocketServer, createWebSocketStream } from "ws";

const TICKET_TTL_MS = 60_000;
const MAX_TICKETS = 100;  // outstanding at once; the oldest go first
const tickets = new Map();  // ticket -> expiry (ms)

export function issueBridgeTicket() {
  const now = Date.now();
  for (const [t, exp] of tickets) if (exp <= now) tickets.delete(t);
  while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value);
  const ticket = crypto.randomBytes(24).toString("base64url");
  tickets.set(ticket, now + TICKET_TTL_MS);
  return { ticket, expiresInMs: TICKET_TTL_MS };
}

// Uses the ticket up: true only the first time, and only before it expires.
function redeemTicket(ticket) {
  const exp = tickets.get(ticket);
  if (exp === undefined) return false;
  tickets.delete(ticket);
  return exp > Date.now();
}

export function attachMqttBridge(httpsServer, { mqttUrl, logger = console }) {
  const { hostname, port } = new URL(mqttUrl || "mqtt://localhost:1883");
  const wss = new WebSocketServer({ noServer: true });

  httpsServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "https://x");
    if (url.pathname !== "/mqtt") return;  // not ours
    const from = req.socket.remoteAddress?.replace(/^::ffff:/, "") ?? "?";
    if (!redeemTicket(url.searchParams.get("ticket") ?? "")) {
      logger.warn(`[console] live feed refused for ${from}: missing, used or expired ticket`);
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      logger.log(`[console] live feed connected: ${from}`);
      // 1000/1001: closed or left the page; 1006: dropped (e.g. the phone
      // suspended the tab).
      ws.on("close", (code) => logger.log(`[console] live feed closed: ${from} (${code})`));
      const browser = createWebSocketStream(ws);
      const broker = net.connect(Number(port) || 1883, hostname);
      browser.pipe(broker).pipe(browser);
      const close = () => {
        browser.destroy();
        broker.destroy();
      };
      browser.on("error", close);
      broker.on("error", (err) => {
        logger.warn(`[console] MQTT bridge: broker error ${err.message}`);
        close();
      });
      browser.on("close", close);
      broker.on("close", close);
    });
  });
}
