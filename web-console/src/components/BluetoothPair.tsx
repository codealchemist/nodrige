// Pairing Bluetooth controllers and remotes with the Core's machine (the
// Core's controllers/bluetooth.js): scan, pair, forget. Lives on the
// Controllers page; a paired device shows up there as a controller once it
// connects.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { copyText } from "../lib/shortcuts";
import { Icon } from "./icons";

type Found = { address: string; name: string | null; rssi: number | null; icon: string | null; likely: boolean };
type Paired = { address: string; name: string | null; icon: string | null; connected: boolean };
type Pairing = { address: string; name: string | null; steps: { text: string; ok: boolean }[]; done: boolean; ok: boolean };
export type BluetoothStatus = {
  available: boolean;
  powered: boolean | null;
  powerKeysIgnored: boolean;
  scanning: boolean;
  scanEndsAt: string | null;
  found: Found[];
  paired: Paired[];
  pairing: Pairing | null;
};

const GUARD_CMD = "ssh -t bert@nodrige.local 'sudo bash ~/bluetooth.sh'";

// How to put a device in pairing mode, by its name.
function hintFor(name: string | null): string | null {
  const n = name ?? "";
  if (/xiaomi|mi rc/i.test(n)) return "Press Pair first, then hold Home + Menu (or Home + Back, or Home + OK) until its light blinks: the Pi keeps asking for 40 s.";
  if (/wireless controller|dualshock/i.test(n)) return "Hold Share + PS until the light bar flashes fast.";
  if (/dualsense/i.test(n)) return "Hold Create + PS until the light flashes.";
  if (/shutter|selfie/i.test(n)) return "Switch it on: its light blinks.";
  if (/xbox/i.test(n)) return "Hold the pair button on top until the Xbox button flashes fast.";
  if (/joy-con|pro controller/i.test(n)) return "Hold the small sync button until the lights run.";
  return null;
}

function Signal({ rssi }: { rssi: number | null }) {
  if (rssi === null) return null;
  const bars = rssi > -60 ? 4 : rssi > -70 ? 3 : rssi > -80 ? 2 : 1;
  return (
    <span className="bt-signal" title={`Signal ${rssi} dBm${bars >= 3 ? " (close by)" : ""}`} aria-label={`Signal ${bars} of 4`}>
      {[1, 2, 3, 4].map((b) => <i key={b} className={b <= bars ? "on" : ""} />)}
    </span>
  );
}

export function BluetoothPair({ open: startOpen = false }: { open?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(startOpen);
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const q = useQuery({
    queryKey: ["bluetooth"],
    queryFn: () => api<BluetoothStatus>("/controllers/bluetooth"),
    enabled: open,
    refetchInterval: (query) => {
      const s = query.state.data;
      return s && (s.scanning || (s.pairing && !s.pairing.done)) ? 1500 : 10000;
    },
  });
  const update = (s: BluetoothStatus) => {
    qc.setQueryData(["bluetooth"], s);
    void qc.invalidateQueries({ queryKey: ["controllers"] });
  };
  const scan = useMutation({ mutationFn: () => api<BluetoothStatus>("/controllers/bluetooth/scan", { method: "POST", body: JSON.stringify({ seconds: 60 }) }), onSuccess: update });
  const stop = useMutation({ mutationFn: () => api<BluetoothStatus>("/controllers/bluetooth/stop", { method: "POST" }), onSuccess: update });
  const pair = useMutation({
    mutationFn: (address: string) => api<BluetoothStatus>("/controllers/bluetooth/pair", { method: "POST", body: JSON.stringify({ address }) }),
    onSuccess: update,
  });
  // Closing stops the scan and clears its results on the Core too.
  const clear = useMutation({
    mutationFn: (resultOnly: boolean) =>
      api<BluetoothStatus>("/controllers/bluetooth/clear", { method: "POST", body: JSON.stringify({ resultOnly }) }),
    onSuccess: update,
  });
  const close = () => {
    clear.mutate(false);
    setShowAll(false);
    setOpen(false);
  };
  const forget = useMutation({
    mutationFn: (address: string) => api<BluetoothStatus>(`/controllers/bluetooth/${encodeURIComponent(address)}`, { method: "DELETE" }),
    onSuccess: update,
  });

  if (!open) {
    return (
      <button type="button" className="secondary bt-open" onClick={() => setOpen(true)}>
        <Icon name="bluetooth" size={16} /> Pair a Bluetooth device
      </button>
    );
  }
  const s = q.data;
  const busy = Boolean(s?.pairing && !s.pairing.done);
  const secondsLeft = s?.scanEndsAt ? Math.max(0, Math.round((Date.parse(s.scanEndsAt) - Date.now()) / 1000)) : 0;
  const shown = s ? (showAll ? s.found : s.found.filter((d) => d.likely || d.name)) : [];
  const hidden = s ? s.found.length - shown.length : 0;

  return (
    <article className="card bt-card">
      <div className="card-head">
        <div className="card-title">
          <strong>Pair a Bluetooth device</strong>
          <span className="muted small wrap-text">
            Gamepads (DualShock 4, DualSense, Xbox…) and remotes (Mi TV remotes, shutter buttons…). Put it in pairing mode,
            then Scan: it shows up within a few seconds.
          </span>
        </div>
        <div className="bt-actions">
          {s?.scanning ? (
            <button type="button" className="secondary" onClick={() => stop.mutate()}>
              Stop ({secondsLeft} s)
            </button>
          ) : (
            <button type="button" onClick={() => scan.mutate()} disabled={!s?.available || scan.isPending}>
              <Icon name="bluetooth" size={16} /> Scan
            </button>
          )}
          <button type="button" className="icon-only subtle" onClick={close} disabled={busy} title={busy ? "Pairing… wait for it to finish" : "Close (stops the scan and clears it)"} aria-label="Close">
            ×
          </button>
        </div>
      </div>

      {q.error && <p className="error small">{q.error.message}</p>}
      {s && !s.available && <p className="error small">Bluetooth isn't available on the Core's machine.</p>}
      {s?.available && s.powered === false && (
        <p className="error small">Bluetooth is off. Turn it on once with: <code>{GUARD_CMD}</code></p>
      )}
      {s?.available && !s.powerKeysIgnored && (
        <div className="bt-warn small">
          <span>
            <strong>A remote's Power button could switch the Pi off</strong> until it's told to ignore power keys. Run once
            (asks for the Pi's password):
          </span>
          <div className="cert-cmd">
            <code>{GUARD_CMD}</code>
            <button
              type="button"
              className="secondary small"
              onClick={async () => {
                if (await copyText(GUARD_CMD)) {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }
              }}
            >
              <Icon name="copy" size={14} /> {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}

      {s?.pairing && (
        <div className={`bt-pairing ${s.pairing.done ? (s.pairing.ok ? "ok" : "bad") : ""}`}>
          <div className="bt-pairing-head">
            <strong>{s.pairing.name ?? s.pairing.address}</strong>
            {s.pairing.done && (
              <button type="button" className="icon-only subtle" onClick={() => clear.mutate(true)} title="Dismiss" aria-label="Dismiss this result">
                ×
              </button>
            )}
          </div>
          <ul>
            {s.pairing.steps.map((st, i) => (
              <li key={i} className={st.ok ? "" : "bad"}>{st.ok ? "✓" : "✕"} {st.text}</li>
            ))}
            {!s.pairing.done && <li className="muted">…</li>}
          </ul>
          {s.pairing.done && s.pairing.ok && <span className="small">It appears below under your controllers once it's connected.</span>}
        </div>
      )}

      {s?.scanning && shown.length === 0 && <p className="muted small">Looking… put the device in pairing mode now.</p>}
      {shown.length > 0 && (
        <ul className="bt-list">
          {shown.map((d) => {
            const hint = hintFor(d.name);
            return (
              <li key={d.address} className={d.likely ? "likely" : ""}>
                <Icon name={d.likely ? "gamepad" : "bluetooth"} size={18} />
                <span className="bt-text">
                  <strong>{d.name ?? "Unnamed device"}</strong>
                  <span className="muted small">
                    <span className="mono">{d.address}</span>
                    {hint && <> · {hint}</>}
                  </span>
                </span>
                <Signal rssi={d.rssi} />
                <button type="button" className={d.likely ? "" : "secondary"} disabled={busy || pair.isPending} onClick={() => pair.mutate(d.address)}>
                  Pair
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && (
        <button type="button" className="link small bt-more" onClick={() => setShowAll(true)}>
          Show {hidden} unnamed device{hidden === 1 ? "" : "s"} (phones, TVs… or a remote that hasn't said its name yet)
        </button>
      )}
      {pair.error && <p className="error small">{pair.error.message}</p>}

      {s && s.paired.length > 0 && (
        <>
          <h3 className="bt-sub">Paired with the Core's machine</h3>
          <ul className="bt-list">
            {s.paired.map((d) => (
              <li key={d.address}>
                <Icon name={/^input-/.test(d.icon ?? "") ? "gamepad" : "bluetooth"} size={18} />
                <span className="bt-text">
                  <strong>{d.name ?? "Unnamed device"}</strong>
                  <span className="muted small mono">{d.address}</span>
                </span>
                <span className={`state-pill ${d.connected ? "on" : "unknown"}`}>
                  <span className="live-dot" />
                  {d.connected ? "Connected" : "Not connected"}
                </span>
                <button
                  type="button"
                  className="link small danger-link"
                  disabled={forget.isPending}
                  onClick={() => confirm(`Forget ${d.name ?? d.address}? It has to be paired again to use it.`) && forget.mutate(d.address)}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {forget.error && <p className="error small">{forget.error.message}</p>}
      <p className="muted small">
        A DualShock 3 or PS Move navigation controller can't pair this way: connect it to your Mac with a USB data cable and
        run <code>deploy/pi/pair-nav.sh bert@nodrige.local</code>.
      </p>
    </article>
  );
}
