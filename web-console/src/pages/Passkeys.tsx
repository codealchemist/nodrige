// Passkeys for signing in to the console (lib/passkeys.ts): the list under
// Settings › Passkeys, and a one-time offer to add one after signing in with
// the token on a device that could use it.
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { addPasskey, passkeySupport, type Passkey, type PasskeysResponse } from "../lib/passkeys";
import { ago } from "../components/bits";
import { CertGuideLink } from "../components/CertSetup";
import { useCertTrust } from "../lib/certTrust";
import { Icon } from "../components/icons";

const NUDGE_KEY = "nodrige.passkeyNudge";
const nudgeDismissed = () => {
  try {
    return localStorage.getItem(NUDGE_KEY) === "done";
  } catch {
    return true;
  }
};
const dismissNudge = () => {
  try {
    localStorage.setItem(NUDGE_KEY, "done");
  } catch {
    /* private mode: it comes back next time */
  }
};

const usePasskeys = () => useQuery({ queryKey: ["passkeys"], queryFn: () => api<PasskeysResponse>("/auth/passkeys") });

function AddButton({ onAdded, label = "Add a passkey for this device" }: { onAdded?: (p: Passkey) => void; label?: string }) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: () => addPasskey(),
    onSuccess: (p) => {
      dismissNudge();
      void qc.invalidateQueries({ queryKey: ["passkeys"] });
      onAdded?.(p);
    },
  });
  return (
    <>
      <button type="button" onClick={() => add.mutate()} disabled={add.isPending}>
        <Icon name="key" size={16} /> {add.isPending ? "Waiting for your device…" : label}
      </button>
      {add.error && <p className="error small">{add.error.message} <CertHint /></p>}
    </>
  );
}

function CertHint() {
  return useCertTrust() === "untrusted" ? <CertGuideLink /> : null;
}

export function PasskeysCard() {
  const qc = useQueryClient();
  const q = usePasskeys();
  const support = passkeySupport();
  const [added, setAdded] = useState("");
  const remove = useMutation({
    mutationFn: (id: string) => api(`/auth/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["passkeys"] }),
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api(`/auth/passkeys/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["passkeys"] }),
  });
  const list = q.data?.passkeys ?? [];
  return (
    <div className="card integration passkeys">
      <div className="card-head">
        <div className="card-title">
          <strong>Passkeys</strong>
          <span className="muted small wrap-text">
            Sign in to this console with your device's fingerprint, face or screen lock instead of the token. Each
            device (or password manager) gets its own; removing one signs that device out.
          </span>
        </div>
      </div>
      {q.error && <p className="error small">{q.error.message}</p>}
      {list.length === 0 && q.data && <p className="muted small">No passkeys yet.</p>}
      {list.length > 0 && (
        <ul className="passkey-list">
          {list.map((p) => (
            <li key={p.id}>
              <Icon name="key" size={16} />
              <span className="passkey-text">
                <input
                  defaultValue={p.name}
                  maxLength={40}
                  aria-label="Passkey name"
                  onBlur={(e) => e.target.value.trim() && e.target.value !== p.name && rename.mutate({ id: p.id, name: e.target.value })}
                />
                <span className="muted small">
                  {p.site} · added {ago(p.createdAt)}
                  {p.lastUsedAt ? ` · used ${ago(p.lastUsedAt)}` : " · not used yet"}
                  {p.synced ? " · synced" : ""}
                  {p.current ? " · signed in with it now" : ""}
                </span>
              </span>
              <button
                type="button"
                className="link small danger-link"
                onClick={() =>
                  confirm(`Remove "${p.name}"? Devices signed in with it are signed out${p.current ? ", this one included" : ""}.`) &&
                  remove.mutate(p.id)
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {remove.error && <p className="error small">{remove.error.message}</p>}
      {support.ok ? (
        <div className="card-actions">
          <AddButton onAdded={(p) => setAdded(`Added "${p.name}". Next time, sign in with it.`)} />
          {added && <span className="small">{added}</span>}
        </div>
      ) : (
        <p className="muted small">
          {support.reason}{" "}
          {support.nameUrl && (
            <>
              Open <a href={support.nameUrl.replace(/\/console\/.*$/, "/console/settings/passkeys")}>the console at nodrige.local</a> to add one.
            </>
          )}
        </p>
      )}
      <p className="muted small">
        Each device has to trust the Core's certificate once, or its browser won't offer passkeys.{" "}
        <CertGuideLink>How to set up a device</CertGuideLink>
      </p>
    </div>
  );
}

// After signing in with the token on a device that could use a passkey: a
// one-time offer to add one. Hidden once it's added or dismissed.
export function PasskeyNudge() {
  const q = usePasskeys();
  const trust = useCertTrust();
  const { pathname } = useLocation();
  const [hidden, setHidden] = useState(nudgeDismissed);
  const [done, setDone] = useState("");
  useEffect(() => {
    if (done) {
      const t = setTimeout(() => setHidden(true), 4000);
      return () => clearTimeout(t);
    }
  }, [done]);
  if (hidden || trust === "untrusted" || pathname.endsWith("/settings/passkeys") || !passkeySupport().ok || !q.data?.available) return null;
  if (!done && q.data.passkeys.some((p) => p.current)) return null;  // signed in with one already
  return (
    <div className="passkey-nudge card" role="status">
      <Icon name="key" />
      {done ? (
        <span>{done}</span>
      ) : (
        <>
          <span className="grow">
            <strong>Skip the token next time.</strong>{" "}
            <span className="muted small">Add a passkey for this device and sign in with its fingerprint, face or screen lock.</span>
          </span>
          <AddButton label="Add passkey" onAdded={(p) => setDone(`Passkey "${p.name}" added. Manage passkeys in Settings.`)} />
          <button
            type="button"
            className="link small"
            onClick={() => {
              dismissNudge();
              setHidden(true);
            }}
          >
            Not now
          </button>
          <Link to="/settings/passkeys" className="small">Settings</Link>
        </>
      )}
    </div>
  );
}
