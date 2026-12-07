// Watches: the Zepp OS app on an Amazfit watch (nodrige/watch-app). Add one
// here, then type the 6-digit code it gets into the app's settings in the
// Zepp phone app; the watch then shows the config picked here. A new code
// re-pairs a watch (the old pairing stops working once it's used), removing
// it unpairs it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type ConfigMeta, type Watch } from "../lib/api";
import { ago } from "../components/bits";
import { Icon, PageHead } from "../components/icons";

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function left(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function WatchesPage() {
  const configs = useQuery({ queryKey: ["configs"], queryFn: () => api<ConfigMeta[]>("/configs") });
  // While a code waits, check often so "Paired" shows as soon as it's used.
  const [waiting, setWaiting] = useState(false);
  const watches = useQuery({
    queryKey: ["watches"],
    queryFn: () => api<Watch[]>("/watches"),
    refetchInterval: waiting ? 2000 : 15000,
  });
  useEffect(() => setWaiting(Boolean(watches.data?.some((w) => w.pairing))), [watches.data]);
  const [adding, setAdding] = useState(false);
  const list = watches.data ?? [];

  return (
    <section>
      <PageHead
        title="Watches"
        sub={watches.data ? `${list.length} watch${list.length === 1 ? "" : "es"} · ${list.filter((w) => w.paired).length} paired` : undefined}
      >
        {!adding && list.length > 0 && (
          <button onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} /> Add a watch
          </button>
        )}
      </PageHead>
      {watches.error && <p className="error">{String(watches.error.message)}</p>}
      {(adding || (watches.data && list.length === 0)) && (
        <AddWatch configs={configs.data ?? []} onDone={() => setAdding(false)} canCancel={list.length > 0} />
      )}
      <div className="watch-list">
        {list.map((w) => (
          <WatchCard key={w.id} w={w} configs={configs.data ?? []} />
        ))}
      </div>
    </section>
  );
}

function AddWatch({ configs, onDone, canCancel }: { configs: ConfigMeta[]; onDone: () => void; canCancel: boolean }) {
  const qc = useQueryClient();
  const [name, setName] = useState("T-Rex 3");
  const [configId, setConfigId] = useState("default");
  useEffect(() => {
    if (configs.length && !configs.some((c) => c.id === configId)) setConfigId(configs[0].id);
  }, [configs, configId]);
  const add = useMutation({
    mutationFn: () => api<Watch>("/watches", { method: "POST", body: JSON.stringify({ name: name.trim(), configId }) }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["watches"] });
      onDone();
    },
  });
  return (
    <div className="card watch-add">
      <div className="watch-add-intro">
        <Icon name="watch" size={28} />
        <div>
          <strong>Add a watch</strong>
          <p className="muted small">
            For the nodrige app on an Amazfit watch. You'll get a 6-digit code to type in the app's settings, in the
            Zepp app on your phone.
          </p>
        </div>
      </div>
      <form
        className="watch-add-form"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <label>
          <span className="small muted">Name</span>
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="T-Rex 3" autoFocus />
        </label>
        <label>
          <span className="small muted">Shows the config</span>
          <select value={configId} onChange={(e) => setConfigId(e.target.value)}>
            {configs.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
        <div className="row">
          <button type="submit" disabled={!name.trim() || add.isPending}>{add.isPending ? "Adding…" : "Add and get a code"}</button>
          {canCancel && <button type="button" className="secondary" onClick={onDone}>Cancel</button>}
        </div>
      </form>
      {add.error && <p className="error small">{String(add.error.message)}</p>}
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
  const code = useMutation({ mutationFn: () => api<Watch>(`/watches/${w.id}/code`, { method: "POST" }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => api(`/watches/${w.id}`, { method: "DELETE" }), onSuccess: refresh });
  const [name, setName] = useState(w.name);
  useEffect(() => setName(w.name), [w.name]);
  const now = useNow(Boolean(w.pairing));
  const expiresIn = w.pairing ? Date.parse(w.pairing.expiresAt) - now : 0;
  const pairing = w.pairing && expiresIn > 0 ? w.pairing : null;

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

      {pairing ? (
        <div className="pair-box">
          <div className="pair-code" aria-label={`Pairing code ${pairing.code.split("").join(" ")}`}>
            {pairing.code.slice(0, 3)}
            <span> </span>
            {pairing.code.slice(3)}
          </div>
          <p className="small muted">Valid for {left(expiresIn)}. Usable once.</p>
          <ol className="pair-steps small">
            <li>On your phone, open the <strong>Zepp</strong> app.</li>
            <li><strong>Device</strong> → your watch → its app list → <strong>nodrige</strong> → <strong>Settings</strong>.</li>
            <li>Tap <strong>Pair</strong> and type this code. This page updates when the watch is paired.</li>
          </ol>
          {w.paired && <p className="small muted">It's paired now: once this code is used, the old pairing stops working.</p>}
        </div>
      ) : (
        !w.paired && (
          <div className="pair-box expired">
            <p className="small">The code expired before it was used.</p>
            <button onClick={() => code.mutate()} disabled={code.isPending}>Get a new code</button>
          </div>
        )
      )}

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
        <dt>Added</dt>
        <dd>{ago(w.createdAt)}</dd>
      </dl>
      {(save.error || code.error || remove.error) && (
        <p className="error small">{String((save.error ?? code.error ?? remove.error)?.message)}</p>
      )}
      <div className="card-actions">
        {w.paired && !pairing && (
          <button className="secondary" onClick={() => code.mutate()} disabled={code.isPending}>
            Pair again
          </button>
        )}
        <span className="grow" />
        <button
          className="danger"
          onClick={() => confirm(`Remove ${w.name}? The watch stops working until it's added and paired again.`) && remove.mutate()}
          disabled={remove.isPending}
        >
          <Icon name="trash" size={15} /> Remove
        </button>
      </div>
    </div>
  );
}
