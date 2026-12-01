// Passkeys: sign in with the device (fingerprint, face, screen lock) instead
// of typing the Core's token. The Core keeps them (identity/passkeys.js);
// signing in with one gives this browser a session token in place of the
// main token.
//
// Browsers only offer passkeys on a name over trusted HTTPS (or localhost),
// never on an IP address, so the console has to be opened at nodrige.local.
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { api, ApiError, setToken } from "./api";
import { noteCertError } from "./certTrust";

export type Passkey = {
  id: string;
  name: string;
  site: string;
  createdAt: string;
  lastUsedAt: string | null;
  synced: boolean;
  current: boolean;
};
export type PasskeysResponse = { passkeys: Passkey[]; available: boolean; site?: string; reason?: string };

const isIp = (host: string) => /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") || host.startsWith("[");

// Whether passkeys can work at this address, and if not, why.
export function passkeySupport(): { ok: true } | { ok: false; reason: string; nameUrl?: string } {
  if (!browserSupportsWebAuthn()) return { ok: false, reason: "This browser doesn't support passkeys." };
  const { hostname } = location;
  if (isIp(hostname)) {
    const nameUrl = `${location.protocol}//nodrige.local${location.port ? `:${location.port}` : ""}${location.pathname}`;
    return { ok: false, reason: "Passkeys need the Core's name, not its IP address.", nameUrl };
  }
  if (!window.isSecureContext) return { ok: false, reason: "Passkeys need HTTPS with a certificate this device trusts." };
  return { ok: true };
}

// The browser's errors in plainer words, keeping its own name and message:
// NotAllowedError covers a cancelled prompt, a timeout and a refusal by the
// passkey provider alike, so the original is what tells them apart.
function explain(err: unknown): Error {
  const e = err as Error & { name?: string; code?: string; cause?: unknown };
  console.warn("[passkeys]", e?.name, e?.code, e?.message, e?.cause ?? "");
  // Chrome refuses passkeys "on sites with TLS certificate errors".
  if (noteCertError(e, "The passkey prompt was refused") || noteCertError(e?.cause, "The passkey prompt was refused")) {
    return new Error("This device doesn't trust the Core's certificate yet, so the browser won't use passkeys here.");
  }
  const raw = e?.name ? ` (${e.name}${e.message ? `: ${e.message}` : ""})` : "";
  if (e?.name === "NotAllowedError") return new Error(`Cancelled, timed out, or refused by the passkey provider.${raw}`);
  if (e?.name === "InvalidStateError") return new Error(`This device already has a passkey for the Core.${raw}`);
  if (e?.name === "SecurityError") return new Error(`The browser refused this address for passkeys.${raw}`);
  return new Error(`${e?.message || String(err)}${raw}`);
}

// Signs in with a passkey: on success, this browser uses the session it gets.
export async function signInWithPasskey(): Promise<string> {
  const post = async <T,>(path: string, body?: unknown): Promise<T> => {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, json.error ?? res.statusText, json);
    return json as T;
  };
  const optionsJSON = await post<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/auth/passkeys/login/options");
  let response;
  try {
    response = await startAuthentication({ optionsJSON });
  } catch (err) {
    throw explain(err);
  }
  const { token, passkey } = await post<{ token: string; passkey: string }>("/auth/passkeys/login/verify", { response });
  setToken(token);
  return passkey;
}

// Adds a passkey for this device (signed in already).
export async function addPasskey(name?: string): Promise<Passkey> {
  const optionsJSON = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/auth/passkeys/register/options", { method: "POST" });
  let response;
  try {
    response = await startRegistration({ optionsJSON });
  } catch (err) {
    throw explain(err);
  }
  return api<Passkey>("/auth/passkeys/register/verify", { method: "POST", body: JSON.stringify({ response, name }) });
}

// Ends a passkey session on the Core (the main token has nothing to end).
export async function endSession() {
  await api("/auth/signout", { method: "POST" }).catch(() => {});
}
