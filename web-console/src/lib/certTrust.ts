// Does this device trust the Core's certificate? The Core's HTTPS comes from
// a local CA (deploy/pi/cert.sh) that each device has to trust once. Until
// then the browser warns, and after "proceed anyway" the page loads but
// passkeys and installing the console as an app are refused.
//
// A page can't read its own certificate status, so this goes by what the
// browser refuses:
//   - the service worker (public/sw.js) registers only over a trusted
//     connection: success means trusted, an SSL / security error means not
//     (Chrome: "An SSL certificate error occurred when fetching the script");
//   - a passkey refused "on sites with TLS certificate errors" means not.
// Plain http://localhost (the dev server) needs no certificate. The setup
// page shows the result and why (`reason`), and can check again.
import { useSyncExternalStore } from "react";

export type CertTrust = "trusted" | "untrusted" | "unknown";
type State = { trust: CertTrust; reason: string };

const local = location.protocol === "http:" || location.hostname === "localhost";
let state: State = local
  ? { trust: "trusted", reason: "No certificate needed here (plain HTTP or localhost)." }
  : { trust: "unknown", reason: "Not checked yet." };
const listeners = new Set<() => void>();
function set(trust: CertTrust, reason: string) {
  if (trust === state.trust && reason === state.reason) return;
  state = { trust, reason };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const certTrust = () => state.trust;
export const useCertTrust = (): CertTrust => useSyncExternalStore(subscribe, () => state.trust);
export const useCertTrustState = (): State => useSyncExternalStore(subscribe, () => state);

const CERT_WORDS = /ssl|tls|certificate|cert_/i;
const describe = (e: { name?: string; message?: string }) => `${e.name ?? "Error"}: ${e.message ?? ""}`.trim();

// An error from the browser that blames the certificate marks it untrusted.
// Returns whether it did.
export function noteCertError(err: unknown, what = "The browser refused it"): boolean {
  const e = err as { name?: string; message?: string } | undefined;
  if (e && CERT_WORDS.test(`${e.name ?? ""} ${e.message ?? ""}`)) {
    set("untrusted", `${what}: ${describe(e)}`);
    return true;
  }
  return false;
}

let swUrl = "";

// Installable app: the service worker caches the console itself
// (public/sw.js). Its registration doubles as the trust check, so it runs as
// soon as the console starts (and again from the setup page).
export function registerServiceWorker(url: string) {
  swUrl = url;
  if (local) return;
  if (!("serviceWorker" in navigator)) {
    set("unknown", "This browser has no service workers, so it can't be checked this way.");
    return;
  }
  navigator.serviceWorker
    .register(url)
    .then(() => set("trusted", "The browser accepted the console's service worker, which it only does over a trusted connection."))
    .catch((err: Error) => {
      console.warn("[sw]", err.name, err.message);
      // Safari and Firefox say SecurityError; Chrome says so too, and names
      // the SSL certificate error the first time. Anything vaguer, e.g. in
      // embedded browsers that trust the certificate but don't run service
      // workers, proves nothing.
      if (noteCertError(err, "The browser refused the console's service worker") || err.name === "SecurityError") {
        if (state.trust !== "untrusted") set("untrusted", `The browser refused the console's service worker: ${describe(err)}`);
      } else {
        set("unknown", `The service worker failed for another reason: ${describe(err)}`);
      }
    });
}

// The decisive check for passkeys: a silent ("conditional") passkey request,
// the kind a page makes to offer passkeys in autofill. It shows nothing (no
// field here asks for them). Over a certificate the browser doesn't trust,
// Chrome rejects it at once ("WebAuthn is not supported on sites with TLS
// certificate errors"); otherwise it waits, and it's cancelled after a
// moment. Some Chrome versions refuse the service worker without naming the
// certificate, so this is what catches them. Not on an IP address: passkeys
// can't work there anyway (the console points to nodrige.local instead).
async function probePasskeys() {
  if (local || /^[\d.]+$|:/.test(location.hostname)) return;
  const PKC = window.PublicKeyCredential;
  if (!PKC?.isConditionalMediationAvailable || !(await PKC.isConditionalMediationAvailable().catch(() => false))) return;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 1500);
  try {
    await navigator.credentials.get({
      mediation: "conditional",
      signal: abort.signal,
      publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [], userVerification: "preferred" },
    });
  } catch (err) {
    if (!abort.signal.aborted) noteCertError(err, "The browser refused passkeys here");
    else if (state.trust === "unknown") set("trusted", "The browser accepts passkey requests here, which it only does over a trusted connection.");
  } finally {
    clearTimeout(timer);
  }
}

export function recheckCertTrust() {
  if (swUrl) registerServiceWorker(swUrl);
  void probePasskeys();
}

// The console starts both checks (main.tsx calls registerServiceWorker).
export function startCertChecks(url: string) {
  registerServiceWorker(url);
  void probePasskeys();
}

// A test build (VITE_CERT_TEST=1) can set the state by hand.
if (import.meta.env.VITE_CERT_TEST) Object.assign(window, { __setCertTrust: (t: CertTrust) => set(t, "set by the test build") });
