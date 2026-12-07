// Watches: the Zepp OS app on an Amazfit watch (nodrige/watch-app). Adding
// one: "Add a watch" here makes the Core listen for a pairing request (for a
// couple of minutes); on the phone, the app's settings page in the Zepp app
// taps Pair. The Core takes that first request and stops listening, so the
// network can't flood this page; the request shows here with a 4-digit
// number the phone shows too. Approving it makes a new watch (or re-pairs one
// listed here) with the name and config picked. Removing a watch unpairs it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type ConfigMeta, type Watch, type WatchRequest, type WatchRequests } from "../lib/api";
import { ago } from "../components/bits";
import { Icon, PageHead } from "../components/icons";

const NEW = "__new__";

export function WatchesPage() {
  const qc = useQueryClient();
  const configs = useQuery({ queryKey: ["configs"], queryFn: () => api<ConfigMeta[]>("/configs") });
  const watches = useQuery({ queryKey: ["watches"], queryFn: () => api<Watch[]>("/watches"), refetchInterval: 15000 });
  // Check often only while listening or while a request waits.
  const requests = useQuery({
    queryKey: ["watch-requests"],
    queryFn: () => api<WatchRequests>("/watches/requests"),
    refetchInterval: (q) => (q.state.data?.listening || q.state.data?.requests.length ? 2000 : 15000),
  });
  const refreshRequests = () => qc.invalidateQueries({ queryKey: ["watch-requests"] });
  const listen = useMutation({ mutationFn: () => api("/watches/listen", { method: "POST", body: "{}" }), onSuccess: refreshRequests });
  const stop = useMutation({ mutationFn: () => api("/watches/listen", { method: "DELETE" }), onSuccess: refreshRequests });

  const list = watches.data ?? [];
  const waiting = requests.data?.requests ?? [];
  const listening = requests.data?.listening ?? null;
  const error = watches.error ?? requests.error ?? listen.error ?? stop.error;

  return (
    <section>
      <PageHead
        title="Watches"
        sub={watches.data ? `${list.length} watch${list.length === 1 ? "" : "es"} · ${list.filter((w) => w.paired).length} paired` : undefined}
      >
        {requests.data && !listening && waiting.length === 0 && list.length > 0 && (
          <button onClick={() => listen.mutate()} disabled={listen.isPending}>
            <Icon name="watch" size={15} /> Add a watch
          </button>
        )}
      </PageHead>
      {error && <p className="error">{String(error.message)}</p>}

      {waiting.length > 0 && (
        <div className="watch-requests">
          {waiting.map((r) => (
            <PairRequest key={r.id} r={r} watches={list} configs={configs.data ?? []} />
          ))}
        </div>
      )}

      {listening && waiting.length === 0 && (
        <Listening until={listening} onStop={() => stop.mutate()} onExpired={refreshRequests} />
      )}

      {watches.data && requests.data && !listening && waiting.length === 0 && list.length === 0 && (
        <div className="empty-state watch-how">
          <Icon name="watch" size={32} />
          <p>No watches yet.</p>
          <p className="muted small">Install the nodrige app on your Amazfit watch, then add it here.</p>
          <button onClick={() => listen.mutate()} disabled={listen.isPending}>
            <Icon name="watch" size={15} /> Add a watch
          </button>
        </div>
      )}

      <div className="watch-list">
        {list.map((w) => (
          <WatchCard key={w.id} w={w} configs={configs.data ?? []} />
        ))}
      </div>
    </section>
  );
}

// The Core takes the next pairing request until `until`, then stops.
function Listening({ until, onStop, onExpired }: { until: string; onStop: () => void; onExpired: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.round((new Date(until).getTime() - now) / 1000));
  useEffect(() => {
    if (left === 0) onExpired();
  }, [left === 0]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="card watch-listening">
      <div className="watch-listening-head">
        <span className="state-pill on">
          <span className="live-dot" />
          Listening
        </span>
        <strong>Waiting for a watch…</strong>
        <span className="grow" />
        <span className="mono muted small">
          {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
        </span>
      </div>
      <p className="muted small">
        On your phone, open the <strong>Zepp</strong> app → <strong>Device</strong> → your watch → its app list →{" "}
        <strong>nodrige</strong> → <strong>Settings</strong>, and tap <strong>Pair</strong>. The first request that
        arrives shows up here, and the Core stops listening.
      </p>
      <div className="row">
        <button type="button" className="secondary" onClick={onStop}>
          Stop
        </button>
      </div>
    </div>
  );
}

function PairRequest({ r, watches, configs }: { r: WatchRequest; watches: Watch[]; configs: ConfigMeta[] }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState(NEW);
  const [name, setName] = useState("T-Rex 3");
  const [configId, setConfigId] = useState("default");
  useEffect(() => {
    if (configs.length && !configs.some((c) => c.id === configId)) setConfigId(configs[0].id);
  }, [configs, configId]);
  const done = () => Promise.all([qc.invalidateQueries({ queryKey: ["watch-requests"] }), qc.invalidateQueries({ queryKey: ["watches"] })]);
  const approve = useMutation({
    mutationFn: () =>
      api<Watch>(`/watches/requests/${r.id}/approve`, {
        method: "POST",
        body: JSON.stringify(target === NEW ? { name: name.trim(), configId } : { watchId: target }),
      }),
    onSuccess: done,
  });
  const deny = useMutation({ mutationFn: () => api(`/watches/requests/${r.id}/deny`, { method: "POST" }), onSuccess: done });

  return (
    <div className="card watch-request">
      <div className="watch-request-head">
        <div className="watch-check" aria-label={`Match number ${r.check.split("").join(" ")}`}>{r.check}</div>
        <div>
          <strong>A phone wants to pair a watch</strong>
          <p className="muted small">
            Approve only if your phone shows <strong>{r.check}</strong>. {r.from && <>From {r.from}, </>}
            {ago(r.createdAt)}.
          </p>
        </div>
      </div>
      <form
        className="watch-request-form"
        onSubmit={(e) => {
          e.preventDefault();
          approve.mutate();
        }}
      >
        <label>
          <span className="small muted">Pair as</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value={NEW}>A new watch</option>
            {watches.map((w) => (
              <option key={w.id} value={w.id}>Re-pair “{w.name}”</option>
            ))}
          </select>
        </label>
        {target === NEW && (
          <>
            <label>
              <span className="small muted">Name</span>
              <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="T-Rex 3" />
            </label>
            <label>
              <span className="small muted">Shows the config</span>
              <select value={configId} onChange={(e) => setConfigId(e.target.value)}>
                {configs.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          </>
        )}
        <div className="row">
          <button type="submit" disabled={(target === NEW && !name.trim()) || approve.isPending}>
            {approve.isPending ? "Approving…" : "Approve"}
          </button>
          <button type="button" className="danger" onClick={() => deny.mutate()} disabled={deny.isPending}>
            Deny
          </button>
        </div>
      </form>
      {(approve.error || deny.error) && <p className="error small">{String((approve.error ?? deny.error)?.message)}</p>}
    </div>
  );
}

function WatchCard({ w, configs }: { w: Watch; configs: ConfigMeta[] }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["watches"] });
  const save = useMutation({
    mutationFn: (patch: Partial<Pick<Watch, "name" | "configId">>) =>
      api<Watch>(`/watches/${w.id}`, { method: "PATCH", body: JSON.stringify(patch) }),
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: () => api(`/watches/${w.id}`, { method: "DELETE" }), onSuccess: refresh });
  const [name, setName] = useState(w.name);
  useEffect(() => setName(w.name), [w.name]);

  return (
    <div className="card watch-card">
      <div className="card-head">
        <div className="card-title">
          <strong>
            <Icon name="watch" size={16} />{" "}
            <input
              className="watch-name"
              value={name}
              maxLength={40}
              aria-label="Watch name"
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() && name.trim() !== w.name && save.mutate({ name: name.trim() })}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </strong>
          <span className="mono muted small">watch-{w.id}</span>
        </div>
        <span className={`state-pill ${w.paired ? "on" : "unknown"}`}>
          <span className="live-dot" />
          {w.paired ? "paired" : "not paired"}
        </span>
      </div>
      <dl>
        <dt>Config</dt>
        <dd>
          <select value={w.configId} onChange={(e) => save.mutate({ configId: e.target.value })} aria-label="Config this watch shows">
            {!configs.some((c) => c.id === w.configId) && <option value={w.configId}>{w.configId} (deleted)</option>}
            {configs.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </dd>
        <dt>Last used</dt>
        <dd>{w.paired ? ago(w.lastSeen ?? undefined) : "–"}</dd>
        <dt>Paired</dt>
        <dd>{ago(w.pairedAt ?? w.createdAt)}</dd>
      </dl>
      {(save.error || remove.error) && <p className="error small">{String((save.error ?? remove.error)?.message)}</p>}
      <div className="card-actions">
        <span className="grow" />
        <button
          className="danger"
          onClick={() => confirm(`Remove ${w.name}? The watch stops working until it's paired again.`) && remove.mutate()}
          disabled={remove.isPending}
        >
          <Icon name="trash" size={15} /> Remove
        </button>
      </div>
    </div>
  );
}
