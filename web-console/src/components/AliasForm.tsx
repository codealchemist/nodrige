// Edits a device's alias: the name the console shows for it (the Core keeps
// it as the device's `name`). Empty resets it to the device ID. Enter saves,
// Esc cancels.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Device } from "../lib/api";

export function AliasForm({ device, onDone, className = "" }: { device: Device; onDone: () => void; className?: string }) {
  const qc = useQueryClient();
  const [alias, setAlias] = useState(device.name === device.id ? "" : device.name);
  const save = useMutation({
    mutationFn: (name: string) => api<Device>(`/devices/${device.id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["devices"] });
      onDone();
    },
  });
  return (
    <form
      className={`row alias-form ${className}`}
      onClick={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(alias.trim());
      }}
    >
      <input
        autoFocus
        value={alias}
        maxLength={60}
        placeholder={device.id}
        onChange={(e) => setAlias(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onDone();
          }
        }}
        aria-label={`Alias for ${device.id}`}
      />
      <button type="submit" disabled={save.isPending}>Save</button>
      <button type="button" className="secondary" onClick={onDone}>Cancel</button>
      {save.error && <span className="error small">{String(save.error.message)}</span>}
    </form>
  );
}
