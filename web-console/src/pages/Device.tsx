import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type ConfigMeta, type Device } from "../lib/api";
import { useLive } from "../lib/live";
import { ago, ResultBadge, SentConfig, StatePill } from "../components/bits";
import { Icon } from "../components/icons";
import { Health } from "../components/Health";
import { AliasForm } from "../components/AliasForm";
import { copyText, useShortcuts } from "../lib/shortcuts";

export function DevicePage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const devices = useQuery({ queryKey: ["devices"], queryFn: () => api<Device[]>("/devices"), refetchInterval: 15000 });
  const configs = useQuery({ queryKey: ["configs"], queryFn: () => api<ConfigMeta[]>("/configs") });
  const live = useLive();
  const d = devices.data?.find((x) => x.id === id);
  const st = live.status[id] ?? d?.status;
  const [pick, setPick] = useState("");
  const [editing, setEditing] = useState(false);

  const send = useMutation({
    mutationFn: (libraryId: string) =>
      api<{ configVersion: number; libraryVersion: number }>(`/configs/${libraryId}/send`, { method: "POST", body: JSON.stringify({ deviceId: id }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["devices"] }),
  });
  // Brightness: moved locally, sent when the slider is let go.
  const [bright, setBright] = useState<number | null>(null);
  const brightness = useMutation({
    mutationFn: (pct: number) => api<Device>(`/devices/${id}`, { method: "PATCH", body: JSON.stringify({ brightness: pct }) }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["devices"] });
      setBright(null);
    },
  });

  // Restart: asks first; the button stays busy until the panel is back (or 60 s).
  const [restarting, setRestarting] = useState<number | null>(null);
  const restart = useMutation({
    mutationFn: () => api(`/devices/${id}/diag`, { method: "POST", body: JSON.stringify({ action: "reboot" }) }),
    onMutate: () => setRestarting(Date.now()),
    onError: () => setRestarting(null),
  });
  const backOnline = restarting !== null && st?.state === "online" && st.at && Date.parse(st.at) > restarting + 2000;
  useEffect(() => {
    if (backOnline) setRestarting(null);
    if (restarting === null) return;
    const t = setTimeout(() => setRestarting(null), 60_000);
    return () => clearTimeout(t);
  }, [backOnline, restarting]);

  useShortcuts("Device", [
    { keys: ["e", "f2"], label: "Edit the alias", run: () => setEditing(true), when: !!d && !editing },
    { keys: "mod+c", label: "Copy the device ID", run: () => void copyText(id) },
    { keys: "l", label: "Open its logs", run: () => nav(`/logs?source=${encodeURIComponent(id)}`) },
    { keys: "escape", label: "Back to Devices", run: () => nav("/devices"), when: !editing },
  ]);

  if (devices.isLoading) return <p className="muted">Loading…</p>;
  if (!d) return <p className="error">Unknown device {id}</p>;
  const results = live.results[id] ?? [];
  const sendErrors = send.error instanceof ApiError ? ((send.error.body as { errors?: string[] })?.errors ?? []) : [];

  return (
    <section>
      <Link to="/devices" className="back-link"><Icon name="chevronLeft" size={16} /> Devices</Link>
      <header className="page-head">
        <div className="page-title">
          {editing ? (
            <AliasForm device={d} onDone={() => setEditing(false)} />
          ) : (
            <h1>
              {d.name}
              <button className="icon-only subtle" onClick={() => setEditing(true)} title="Edit alias (E)" aria-label="Edit alias"><Icon name="edit" size={16} /></button>
            </h1>
          )}
          {d.name !== d.id && <p className="sub mono">{d.id}</p>}
        </div>
        <div className="page-actions">
          <Link to={`/logs?source=${encodeURIComponent(d.id)}`} className="button secondary-link"><Icon name="terminal" size={16} /> Logs</Link>
          <button
            className="secondary"
            disabled={st?.state !== "online" || restarting !== null}
            onClick={() => confirm(`Restart ${d.name}? It's back in about 10 seconds.`) && restart.mutate()}
            title={st?.state !== "online" ? "The panel is offline" : "Restart the panel"}
          >
            <Icon name="restart" size={16} /> {restarting !== null ? "Restarting…" : "Restart"}
          </button>
          <StatePill state={st?.state} />
        </div>
      </header>
      <div className="brightness-row">
        <span className="brightness-label">
          <Icon name="sun" size={16} /> Screen brightness
        </span>
        <input
          type="range"
          min={5}
          max={100}
          step={5}
          value={bright ?? d.brightness ?? 100}
          onChange={(e) => setBright(Number(e.target.value))}
          onPointerUp={() => bright !== null && brightness.mutate(bright)}
          onKeyUp={() => bright !== null && brightness.mutate(bright)}
          aria-label="Screen brightness"
        />
        <span className="mono brightness-value">{bright ?? d.brightness ?? 100}%</span>
        {st?.state !== "online" && <span className="muted small">sent when the panel is back online</span>}
      </div>

      {restart.error && <p className="error small">Restart not sent: {String((restart.error as Error).message)}</p>}
      <div className="cards">
        <Health deviceId={id} telemetry={live.telemetry[id] ?? d.telemetry} online={st?.state === "online"} />

        <div className="card">
          <h2>Status</h2>
          <dl>
            <dt>State</dt>
            <dd>{st?.state ?? "unknown"}</dd>
            <dt>Since</dt>
            <dd>{ago(st?.at)}</dd>
            <dt>IP</dt>
            <dd>{st?.ip ?? "–"}</dd>
            <dt>Firmware</dt>
            <dd>{st?.fw ?? "–"}</dd>
            <dt>First seen</dt>
            <dd>{ago(d.firstSeen)}</dd>
          </dl>
        </div>

        <div className="card">
          <h2>Config</h2>
          <dl>
            <dt>Running</dt>
            <dd><SentConfig device={d} configs={configs.data} /></dd>
            <dt>Sent</dt>
            <dd>{d.sentConfig ? ago(d.sentConfig.at) : "–"}</dd>
            <dt>Delivery</dt>
            <dd title="The device's own counter: it only accepts increasing numbers">
              #{st?.configVersion ?? d.configVersion ?? "?"}
            </dd>
          </dl>
          <form
            className="row send-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (pick) send.mutate(pick);
            }}
          >
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose a config…</option>
              {configs.data?.map((c) => (
                <option key={c.id} value={c.id}>{c.name} v{c.version}</option>
              ))}
            </select>
            <button type="submit" disabled={!pick || send.isPending}><Icon name="send" size={16} /> {send.isPending ? "Sending…" : "Send"}</button>
          </form>
          {send.isSuccess && <p className="ok small">Sent (delivery #{send.data.configVersion}). The panel applies it and restarts; the result shows below.</p>}
          {send.error && <p className="error small">{String(send.error.message)}</p>}
          {sendErrors.length > 0 && <ul className="error small">{sendErrors.map((e) => <li key={e}>{e}</li>)}</ul>}
        </div>

        <div className="card wide">
          <h2>Config results</h2>
          {results.length === 0 && !d.lastConfigResult && <p className="muted small">Nothing reported yet.</p>}
          <div className="table-scroll">
          <table>
            <tbody>
              {results.map((r) => (
                <tr key={r.receivedAt}>
                  <td>{ago(r.receivedAt)}</td>
                  <td>#{r.configVersion}</td>
                  <td><ResultBadge status={r.status} /></td>
                  <td className="small wrap">{r.errors?.join("; ")}</td>
                </tr>
              ))}
              {results.length === 0 && d.lastConfigResult && (
                <tr>
                  <td>{ago(d.lastConfigResult.at)}</td>
                  <td>#{d.lastConfigResult.configVersion}</td>
                  <td><ResultBadge status={d.lastConfigResult.status} /></td>
                  <td className="small wrap">{d.lastConfigResult.errors.join("; ")}</td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        </div>
      </div>
    </section>
  );
}
