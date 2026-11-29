import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Catalog, type ConfigEntry, type ConfigMeta } from "../lib/api";
import { ago } from "../components/bits";
import { Icon, PageHead } from "../components/icons";
import { useListSelection, useShortcuts } from "../lib/shortcuts";

export function ConfigsPage() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const configs = useQuery({ queryKey: ["configs"], queryFn: () => api<ConfigMeta[]>("/configs") });
  const [newName, setNewName] = useState("");

  const create = useMutation({
    mutationFn: async (body: { name: string; from?: string }) => {
      if (body.from) return api<ConfigEntry>("/configs", { method: "POST", body: JSON.stringify(body) });
      const catalog = await api<Catalog>("/catalog");
      const config = catalog.defaultConfig ?? { menu: [] };
      return api<ConfigEntry>("/configs", { method: "POST", body: JSON.stringify({ name: body.name, config }) });
    },
    onSuccess: (entry) => {
      qc.invalidateQueries({ queryKey: ["configs"] });
      nav(`/configs/${entry.id}`);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/configs/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["configs"] }),
  });

  const ids = configs.data?.map((c) => c.id) ?? [];
  const [sel, setSel, move] = useListSelection(ids);
  const selected = configs.data?.find((c) => c.id === sel);
  const nameInput = useRef<HTMLInputElement>(null);
  const duplicate = (c: ConfigMeta) => create.mutate({ name: `${c.name} copy`, from: c.id });
  const del = (c: ConfigMeta) => {
    if (confirm(`Delete "${c.name}"? This can't be undone.`)) remove.mutate(c.id);
  };
  useShortcuts("Configs", [
    { keys: ["arrowdown", "arrowright", "j"], label: "Select the next config", run: () => move(1) },
    { keys: ["arrowup", "arrowleft", "k"], label: "Select the previous config", run: () => move(-1) },
    { keys: "enter", label: "Open the selected config", run: () => sel && nav(`/configs/${sel}`), when: !!sel },
    { keys: "mod+d", label: "Duplicate it", run: () => selected && duplicate(selected), when: !!selected },
    { keys: ["delete", "backspace"], label: "Delete it (asks first)", run: () => selected && del(selected), when: !!selected },
    { keys: "n", label: "New config (type its name)", run: () => nameInput.current?.focus() },
    { keys: "escape", label: "Clear the selection", run: () => setSel(null), when: !!sel },
  ]);

  return (
    <section>
      <PageHead title="Configs" sub="Menus you can edit, preview and send to a panel">
        <form
          className="row new-config"
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) create.mutate({ name: newName.trim() });
          }}
        >
          <input ref={nameInput} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New config name" aria-label="New config name" />
          <button type="submit" disabled={!newName.trim()}><Icon name="plus" size={16} /> New</button>
        </form>
      </PageHead>
      {create.error && <p className="error small">{String(create.error.message)}</p>}

      <div className="cards">
        {configs.data?.map((c) => (
          <div key={c.id} data-sel-id={c.id} className={`card config-card ${sel === c.id ? "kb-sel" : ""}`}>
            <Link to={`/configs/${c.id}`} className="card-head">
              <div className="card-title">
                <strong>{c.name}</strong>
                <span className="muted small">{c.description || "No description"}</span>
              </div>
              <span className="badge">v{c.version}</span>
            </Link>
            <p className="muted small meta">{c.items} menu items · edited {ago(c.updatedAt)}</p>
            <div className="card-actions">
              <Link to={`/configs/${c.id}`} className="button"><Icon name="edit" size={16} /> Open</Link>
              <span className="grow" />
              <button className="icon-only" title="Duplicate" aria-label="Duplicate" onClick={() => duplicate(c)}>
                <Icon name="copy" />
              </button>
              <button
                className="icon-only danger"
                title="Delete"
                aria-label="Delete"
                onClick={() => del(c)}
              >
                <Icon name="trash" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
