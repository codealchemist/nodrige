// Live device data over MQTT: the browser connects to the Core's /mqtt
// WebSocket bridge (same origin) with the read-only `console` login, and
// subscribes to device presence and config results. Retained presence means
// every device's last state arrives as soon as we connect.
import mqtt, { type MqttClient } from "mqtt";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type DeviceStatus, type Telemetry } from "./api";

export interface ConfigResult {
  type: "config";
  configVersion: number;
  status: "applied" | "unchanged" | "rejected";
  errors?: string[];
  receivedAt: string;
}

export interface LogChunk {
  seq: number;
  text: string;
  lost?: number;
}
type LogListener = (deviceId: string, chunk: LogChunk) => void;

// The Core's game controllers: presses, (dis)connects and actions run.
export type ControllerEvent =
  | { kind: "input"; id: string; control?: string; down?: boolean; connected?: boolean }
  | { kind: "action"; id: string; control: string; trigger: string; item: string; op: string; status: string; message: string };
type ControllerListener = (e: ControllerEvent) => void;

interface Live {
  connected: boolean;
  events: string[];                          // the live connection's recent events, newest last (why it's offline)
  status: Record<string, DeviceStatus>;      // deviceId -> presence
  results: Record<string, ConfigResult[]>;   // deviceId -> newest first
  telemetry: Record<string, Telemetry>;      // deviceId -> latest reading
  // Device log chunks (only flow while a Logs page asks the device to stream).
  onLog: (fn: LogListener) => () => void;
  onController: (fn: ControllerListener) => () => void;
}

const LiveContext = createContext<Live>({ connected: false, events: [], status: {}, results: {}, telemetry: {}, onLog: () => () => {}, onController: () => () => {} });

export function LiveProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [events, setEvents] = useState<string[]>([]);
  const note = (e: string) => {
    const line = `${new Date().toLocaleTimeString()} ${e}`;
    console.info("[live]", e);
    setEvents((all) => [...all, line].slice(-8));
  };
  const [status, setStatus] = useState<Record<string, DeviceStatus>>({});
  const [results, setResults] = useState<Record<string, ConfigResult[]>>({});
  const [telemetry, setTelemetry] = useState<Record<string, Telemetry>>({});
  const client = useRef<MqttClient | null>(null);
  const logListeners = useRef(new Set<LogListener>());
  const controllerListeners = useRef(new Set<ControllerListener>());

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let c: MqttClient | null = null;
    let ticket = "";
    let attempting = false;

    // The bridge takes a one-time ticket, not the token (URLs end up in
    // logs), so every attempt fetches a fresh one first. mqtt.js's own
    // reconnect is off: it would retry with a used ticket and be refused.
    const attempt = async () => {
      clearTimeout(retry);
      if (cancelled || attempting || c?.connected) return;
      attempting = true;
      try {
        ticket = (await api<{ ticket: string }>("/console/ticket", { method: "POST" })).ticket;
        if (cancelled) return;
        if (c) c.reconnect();
        else await start();
      } catch (err) {
        note(`couldn't connect: ${err instanceof Error ? err.message : String(err)}`);
        later();
      } finally {
        attempting = false;
      }
    };
    let fast = false;  // the next retry right away (a reset on coming back)
    const later = () => {
      clearTimeout(retry);
      if (!cancelled) retry = setTimeout(attempt, fast ? 0 : 3000);
      fast = false;
    };
    // Android (and others) suspend background tabs and drop their sockets,
    // and the page may not hear of it until the keepalive times out. Back
    // after more than a few seconds: drop the old socket and connect again
    // at once.
    let hiddenAt = 0;
    const onVisible = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (c?.connected && away > 5000) {
        note(`back after ${Math.round(away / 1000)} s: reconnecting`);
        fast = true;
        c.stream.destroy();  // "close" follows, and then attempt()
      } else if (!c?.connected) {
        void attempt();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    const start = async () => {
      const session = await api<{ mqtt: { path: string; username: string; password: string } }>("/console/session");
      if (cancelled) return;
      note("connecting");
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const cl = mqtt.connect(`${proto}://${location.host}${session.mqtt.path}`, {
        username: session.mqtt.username,
        password: session.mqtt.password,
        reconnectPeriod: 0,
        keepalive: 20,  // a dead link shows within ~30 s
        transformWsUrl: (url) => `${url}?ticket=${encodeURIComponent(ticket)}`,
      });
      c = cl;
      client.current = cl;
      cl.on("close", later);
      cl.on("connect", () => {
        note("connected");
        setConnected(true);
        cl.subscribe(["devices/+/status", "devices/+/cmd/result", "devices/+/telemetry", "devices/+/log", "core/controllers/+"]);
      });
      cl.on("close", () => {
        note("closed");
        setConnected(false);
      });
      cl.on("error", (err) => note(`error: ${err.message}`));
      cl.on("offline", () => note("offline"));
      cl.on("message", (topic, payload) => {
        if (topic.startsWith("core/controllers/")) {
          try {
            const e = { kind: topic.slice(17), ...JSON.parse(payload.toString()) } as ControllerEvent;
            for (const fn of controllerListeners.current) fn(e);
          } catch {}
          return;
        }
        const [, id, kind, sub] = topic.split("/");
        let body: unknown;
        try {
          body = JSON.parse(payload.toString());
        } catch {
          return;
        }
        if (kind === "log") {
          for (const fn of logListeners.current) fn(id, body as LogChunk);
        } else if (kind === "telemetry") {
          setTelemetry((t) => ({ ...t, [id]: { ...(body as Telemetry), at: new Date().toISOString() } }));
        } else if (kind === "status") {
          setStatus((s) => ({ ...s, [id]: { ...(body as DeviceStatus), at: new Date().toISOString() } }));
        } else if (kind === "cmd" && sub === "result" && (body as ConfigResult).type === "config") {
          const r = { ...(body as ConfigResult), receivedAt: new Date().toISOString() };
          setResults((all) => ({ ...all, [id]: [r, ...(all[id] ?? [])].slice(0, 10) }));
        }
      });
    };
    void attempt();
    return () => {
      cancelled = true;
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
      client.current?.end(true);
    };
  }, []);

  const onLog = useMemo(
    () => (fn: LogListener) => {
      logListeners.current.add(fn);
      return () => void logListeners.current.delete(fn);
    },
    []
  );
  const onController = useMemo(
    () => (fn: ControllerListener) => {
      controllerListeners.current.add(fn);
      return () => void controllerListeners.current.delete(fn);
    },
    []
  );
  const value = useMemo(
    () => ({ connected, events, status, results, telemetry, onLog, onController }),
    [connected, events, status, results, telemetry, onLog, onController]
  );
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);
