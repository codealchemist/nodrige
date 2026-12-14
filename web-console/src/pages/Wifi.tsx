// Wi-Fi: the Pi's Wi-Fi watchdog (deploy/pi/wifi.sh) and the system
// messages it leads to. The watchdog checks every 2 minutes: connected, the
// router answering ping, and the broadcast probe (can the Pi still hear
// broadcasts?). Its actions (reconnect, driver reload) and outages become
// messages in the panels' Messages inbox, listed here too.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type SystemMessage, type WifiStatus, type WifiEvent } from "../lib/api";
import { ago } from "../components/bits";
import { Icon, PageHead } from "../components/icons";

const dur = (s: number) => (s < 60 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.round(s / 360) / 10} h`);
const iso = (ts: number) => new Date(ts * 1000).toISOString();

const VERDICT: Record<string, { text: string; cls: string }> = {
  ok: { text: "Healthy", cls: "on" },
  down: { text: "Not connected", cls: "off" },
  waiting: { text: "Broken, waiting to retry", cls: "off" },
  reconnect: { text: "Reconnecting", cls: "info" },
  reload: { text: "Reloading driver", cls: "info" },
};

function eventText(e: WifiEvent): { label: string; cls: string; detail: string } {
  switch (e.kind) {
    case "down": return { label: "Down", cls: "off", detail: "Not connected; NetworkManager asked to connect" };
    case "up": return { label: "Up", cls: "on", detail: `Connected again after ${dur(e.downFor ?? 0)}` };
    case "reconnect": return { label: "Reconnect", cls: "off", detail: e.why ?? "" };
    case "reload": return { label: "Driver reload", cls: "off", detail: e.why ?? "" };
    case "recovered": return { label: "Recovered", cls: "on", detail: `Working again ${dur(e.after ?? 0)} after the action` };
    default: return { label: e.kind, cls: "unknown", detail: "" };
  }
}

export function WifiPage() {
  const qc = useQueryClient();
  const wifi = useQuery({ queryKey: ["wifi"], queryFn: () => api<WifiStatus>("/system/wifi"), refetchInterval: 30000 });
  const messages = useQuery({ queryKey: ["messages"], queryFn: () => api<SystemMessage[]>("/messages"), refetchInterval: 30000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ["messages"] });
  const remove = useMutation({ mutationFn: (id: number) => api(`/messages/${id}`, { method: "DELETE" }), onSuccess: refresh });
  const clear = useMutation({ mutationFn: () => api("/messages", { method: "DELETE" }), onSuccess: refresh });
  const test = useMutation({ mutationFn: () => api("/messages/test", { method: "POST", body: "{}" }), onSuccess: refresh });

  const w = wifi.data;
  const s = w?.stats;
  const verdict = s ? VERDICT[s.verdict] ?? { text: s.verdict, cls: "unknown" } : null;
  const probes = s ? s.probeOk + s.probeFail + s.probeUnclear : 0;
  const error = wifi.error ?? messages.error ?? remove.error ?? clear.error ?? test.error;

  return (
    <section>
      <PageHead title="Wi-Fi" sub={s ? `The Pi's Wi-Fi watchdog · last check ${ago(iso(s.at))}` : "The Pi's Wi-Fi watchdog"}>
        {verdict && <span className={`state-pill ${verdict.cls}`}><span className="live-dot" />{verdict.text}</span>}
      </PageHead>
      {error && <p className="error">{String(error.message)}</p>}

      {w && !w.installed && (
        <div className="empty-state">
          <Icon name="wifi" size={32} />
          <p>The watchdog hasn't reported yet.</p>
          <p className="muted small">On the Pi, run <code>sudo bash ~/nodrige-deploy/wifi.sh</code>; its first check is within 2 minutes.</p>
        </div>
      )}

      {w?.installed && (
        <div className="cards">
          <div className="card wide">
            <div className="stats">
              <Stat label="Reconnects" value={w.counts.week.reconnect} sub={`${w.counts.day.reconnect} today · ${w.counts.month.reconnect} in 30 days`} />
              <Stat label="Driver reloads" value={w.counts.week.reload} sub={`${w.counts.day.reload} today · ${w.counts.month.reload} in 30 days`} />
              <Stat label="Off Wi-Fi" value={w.counts.week.down} unit={w.counts.week.down === 1 ? "time" : "times"}
                sub={`${dur(w.counts.week.downSeconds)} in all, last 7 days`} />
              <Stat
                label="Broadcast probe"
                value={s ? (probes ? `${Math.round((100 * s.probeOk) / probes)}%` : "–") : "–"}
                sub={s ? probeSub(s) : "no stats since boot"}
              />
              <Stat label="Checks" value={s?.checks ?? "–"} sub={s ? `since boot ${ago(iso(s.since))} · ${s.pingFail} ping miss(es)` : ""} />
              <Stat label="ARP requests" value={s?.arp ?? "–"} sub="heard since boot (info only)" />
            </div>
          </div>

          <div className="card wide">
            <div className="card-head"><div className="card-title"><strong>Messages</strong>
              <span className="muted small">Shown in the panels' Messages inbox</span></div>
              <div className="row">
              <button className="secondary" onClick={() => test.mutate()} disabled={test.isPending}>
                <Icon name="send" size={15} /> Send a test message
              </button>
              {!!messages.data?.length && (
                <button className="danger" onClick={() => confirm("Delete all messages?") && clear.mutate()} disabled={clear.isPending}>
                  <Icon name="trash" size={15} /> Clear all
                </button>
              )}
              </div>
            </div>
            {messages.data?.length === 0 && <p className="muted small">No messages.</p>}
            {!!messages.data?.length && (
              <div className="table-scroll"><table><tbody>
                {messages.data.map((m) => (
                  <tr key={m.id}>
                    <td title={new Date(m.at).toLocaleString()}>{ago(m.at)}</td>
                    <td><span className={`state-pill ${m.level === "warning" ? "off" : "info"}`}>{m.level}</span></td>
                    <td><strong>{m.title}</strong></td>
                    <td className="wrap">{m.text}</td>
                    <td><button className="icon-only danger" title="Delete" onClick={() => remove.mutate(m.id)}><Icon name="trash" size={15} /></button></td>
                  </tr>
                ))}
              </tbody></table></div>
            )}
          </div>

          <div className="card wide">
            <div className="card-head"><div className="card-title"><strong>Events</strong>
              <span className="muted small">{w.firstEvent ? `Since ${new Date(w.firstEvent * 1000).toLocaleDateString()}` : "None yet"}</span></div>
            </div>
            {w.events.length === 0 && <p className="muted small">No events: the Wi-Fi hasn't needed help.</p>}
            {w.events.length > 0 && (
              <div className="table-scroll"><table><tbody>
                {w.events.map((e, i) => {
                  const t = eventText(e);
                  return (
                    <tr key={`${e.ts}-${i}`}>
                      <td title={new Date(e.ts * 1000).toLocaleString()}>{new Date(e.ts * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</td>
                      <td><span className={`state-pill ${t.cls}`}>{t.label}</span></td>
                      <td className="wrap">{t.detail}</td>
                    </tr>
                  );
                })}
              </tbody></table></div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function probeSub(s: NonNullable<WifiStatus["stats"]>): string {
  const probes = s.probeOk + s.probeFail + s.probeUnclear;
  if (!probes) return "not run yet since boot";
  if (!s.probeOk && s.probeUnclear) return "the router answers without broadcasting: no test";
  return `${s.probeOk} passed · ${s.probeFail} failed${s.probeUnclear ? ` · ${s.probeUnclear} unclear` : ""}, since boot`;
}

function Stat({ label, value, unit, sub }: { label: string; value: number | string; unit?: string; sub?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}{unit && <small> {unit}</small>}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}
