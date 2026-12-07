// Watches: the Zepp OS app on an Amazfit watch (nodrige/watch-app). Pairing
// starts on the phone: the app's settings page in the Zepp app taps Pair,
// and the request shows up here with a 4-digit number the phone shows too.
// Approving it makes a new watch (or re-pairs one listed here) with the name
// and config picked. Removing a watch unpairs it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type ConfigMeta, type Watch, type WatchRequest } from "../lib/api";
import { ago } from "../components/bits";
import { Icon, PageHead } from "../components/icons";

const NEW = "__new__";

export function WatchesPage() {
  const configs = useQuery({ queryKey: ["configs"], queryFn: () => api<ConfigMeta[]>("/configs") });
  const watches = useQuery({ queryKey: ["watches"], queryFn: () => api<Watch[]>("/watches"), refetchInterval: 15000 });
  // Requests appear when someone taps Pair on a phone: check often.
  const requests = useQuery({ queryKey: ["watch-requests"], queryFn: () => api<WatchRequest[]>("/watches/requests"), refetchInterval: 3000 });
  const list = watches.data ?? [];
  const waiting = requests.data ?? [];

  return (
    <section>
      <PageHead
        title="Watches"
        sub={watches.data ? `${list.length} watch${list.length === 1 ? "" : "es"} · ${list.filter((w) => w.paired).length} paired` : undefined}
      />
      {(watches.error || requests.error) && <p className="error">{String((watches.error ?? requests.error)?.message)}</p>}

      {waiting.length > 0 && (
        <div className="watch-requests">
          {waiting.map((r) => (
            <PairRequest key={r.id} r={r} watches={list} configs={configs.data ?? []} />
          ))}
        </div>
      )}

      {watches.data && waiting.length === 0 && <HowToPair empty={list.length === 0} />}

      <div className="watch-list">
        {list.map((w) => (
          <WatchCard key={w.id} w={w} configs={configs.data ?? []} />
        ))}
      </div>
    </section>
  );
}

function HowToPair({ empty }: { empty: boolean }) {
  return (
    <div className={empty ? "empty-state watch-how" : "watch-how compact"}>
      {empty && <Icon name="watch" size={32} />}
      <p>{empty ? "No watches yet." : "To add or re-pair a watch:"}</p>
      <p className="muted small">
        On your phone, open the <strong>Zepp</strong> app → <strong>Device</strong> → your watch → its app list →{" "}
        <strong>nodrige</strong> → <strong>Settings</strong>, and tap <strong>Pair</strong>. The request shows up here to approve.
      </p>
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
