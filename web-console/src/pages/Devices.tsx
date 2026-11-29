import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, type ConfigMeta, type Device, type Gateway, type GatewayStatus } from "../lib/api";
import { useLive } from "../lib/live";
import { ago, SentConfig, StatePill } from "../components/bits";
import { Icon, PageHead } from "../components/icons";

export function DevicesPage() {
  const devices = useQuery({ queryKey: ["devices"], queryFn: () => api<Device[]>("/devices"), refetchInterval: 15000 });
  const configs = useQuery({ queryKey: ["configs"], queryFn: () => api<ConfigMeta[]>("/configs") });
  const live = useLive();
  const online = devices.data?.filter((d) => (live.status[d.id] ?? d.status)?.state === "online").length ?? 0;

  return (
    <section>
      <PageHead
        title="Devices"
        sub={devices.data ? `${devices.data.length} panel${devices.data.length === 1 ? "" : "s"} · ${online} online` : undefined}
      />
      {devices.isLoading && <p className="muted">Loading…</p>}
      {devices.error && <p className="error">{String(devices.error)}</p>}
      {devices.data?.length === 0 && (
        <div className="empty-state">
          <Icon name="devices" size={32} />
          <p>No devices yet.</p>
          <p className="muted small">Pair a panel and it shows up here once it connects to the Core.</p>
        </div>
      )}
      <div className="cards">
        {devices.data?.map((d) => {
          const st = live.status[d.id] ?? d.status;
          return (
            <Link key={d.id} to={`/devices/${d.id}`} className="card device-card">
              <div className="card-head">
                <div className="card-title">
                  <strong>{d.name}</strong>
                  {d.name !== d.id && <span className="mono muted small">{d.id}</span>}
                </div>
                <StatePill state={st?.state} />
              </div>
              <dl>
                <dt>Config</dt>
                <dd><SentConfig device={d} configs={configs.data} /></dd>
                <dt>IP</dt>
                <dd className="mono">{st?.ip ?? "–"}</dd>
                <dt>Firmware</dt>
                <dd>{st?.fw ?? "–"}</dd>
                {st?.state === "offline" && d.lastSeen && (
                  <>
                    <dt>Last seen</dt>
                    <dd>{ago(d.lastSeen)}</dd>
                  </>
                )}
              </dl>
              <span className="card-go"><Icon name="chevronRight" /></span>
            </Link>
          );
        })}
      </div>
      <Gateways devices={devices.data ?? []} />
    </section>
  );
}

// Provisioning gateways aren't devices: they pair new panels over Bluetooth
// for the Core. Shown apart, only once one has connected.
const REASONS: Record<string, string> = {
  session_fetch_failed: "couldn't fetch the session from the Core",
  qr_not_provided: "no QR was given in time",
  ble_error: "Bluetooth error",
};

function Gateways({ devices }: { devices: Device[] }) {
  const gateways = useQuery({ queryKey: ["gateways"], queryFn: () => api<Gateway[]>("/gateways"), refetchInterval: 15000 });
  const live = useLive();
  if (!gateways.data?.length) return null;
  const nameOf = (id: string) => devices.find((d) => d.id === id)?.name ?? id;

  return (
    <div className="gateways">
      <h2>Provisioning gateways</h2>
      <p className="muted small gateways-note">
        Pair new panels over Bluetooth for the Core. Not devices: they get no config.
      </p>
      <div className="cards">
        {gateways.data.map((g) => {
          const st = (live.status[g.id] as GatewayStatus | undefined) ?? g.status;
          const results = g.provisioning ?? [];
          return (
            <div key={g.id} className="card gateway-card">
              <div className="card-head">
                <div className="card-title">
                  <strong>
                    <Icon name="bluetooth" size={15} /> {g.name}
                  </strong>
                  {g.name !== g.id && <span className="mono muted small">{g.id}</span>}
                </div>
                <StatePill state={st?.state} />
              </div>
              <dl>
                <dt>Now</dt>
                <dd>
                  {st?.state !== "online" ? "–" : st.session ? <>pairing <span className="mono">{st.session.slice(0, 8)}</span></> : "idle"}
                </dd>
                <dt>Version</dt>
                <dd>{st?.version ?? "–"}</dd>
                {st?.state !== "online" && g.lastSeen && (
                  <>
                    <dt>Last seen</dt>
                    <dd>{ago(g.lastSeen)}</dd>
                  </>
                )}
              </dl>
              <div className="gateway-results">
                <span className="muted small">Recent pairings</span>
                {results.length === 0 && <span className="muted small">none yet</span>}
                <ul>
                  {results.slice(0, 5).map((r) => (
                    <li key={r.sessionId + r.at}>
                      <span className={`result ${r.outcome === "success" ? "ok" : "bad"}`}>{r.outcome === "success" ? "paired" : "failed"}</span>
                      {r.deviceId ? (
                        <Link to={`/devices/${r.deviceId}`}>{nameOf(r.deviceId)}</Link>
                      ) : (
                        <span className="muted">{REASONS[r.reason ?? ""] ?? r.reason ?? "unknown reason"}</span>
                      )}
                      <span className="muted small">{ago(r.at)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
