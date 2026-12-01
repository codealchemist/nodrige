// "Set up this device" (/console/setup-device): trusting the Core's local CA
// (lib/certTrust.ts says when it's needed). A web page can't install a
// trusted certificate itself (every OS makes a person confirm that, on
// purpose), so this downloads it and walks through the confirmation on each
// OS. The banner, the sidebar's mini panel and passkey errors link here.
import { useState, useSyncExternalStore } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { recheckCertTrust, useCertTrust, useCertTrustState } from "../lib/certTrust";
import { copyText } from "../lib/shortcuts";
import { Icon, PageHead } from "./icons";

type Os = "mac" | "ios" | "android" | "windows" | "linux";
const OS_LABELS: Record<Os, string> = { mac: "Mac", ios: "iPhone / iPad", android: "Android", windows: "Windows", linux: "Linux" };

function detectOs(): Os {
  const ua = navigator.userAgent;
  // iPadOS reports a Mac; a touch screen gives it away.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Mac OS X|Macintosh/.test(ua)) return "mac";
  if (/Windows/.test(ua)) return "windows";
  return "linux";
}
const isFirefox = () => /Firefox\//.test(navigator.userAgent);

type CaInfo = { name: string; sha256: string; validTo: string };
const FILE = "nodrige-ca.crt";

function Cmd({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="cert-cmd">
      <code>{text}</code>
      <button
        type="button"
        className="secondary small"
        onClick={async () => {
          if (await copyText(text)) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }
        }}
      >
        <Icon name="copy" size={14} /> {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Download() {
  // No download attribute: iOS Safari then offers the certificate as a profile.
  return (
    <a className="button cert-download" href="/ca.crt">
      <Icon name="key" size={16} /> Download {FILE}
    </a>
  );
}

function Steps({ os, ca }: { os: Os; ca?: CaInfo }) {
  const restart = (
    <li>
      <strong>Quit the browser completely and reopen this page.</strong> It keeps its earlier decision until it restarts
      {os === "mac" ? " (⌘Q; Safari doesn't need it)" : os === "android" ? " (swipe it away in recent apps)" : ""}.
    </li>
  );
  const name = ca?.name ?? "nodrige local CA";
  switch (os) {
    case "mac":
      return (
        <ol className="cert-steps">
          <li><Download /> It goes to Downloads.</li>
          <li>
            In Terminal, check its fingerprint (below), then trust it for the whole Mac (asks for the Mac's password):
            <Cmd text={`openssl x509 -in ~/Downloads/${FILE} -noout -fingerprint -sha256`} />
            <Cmd text={`sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/Downloads/${FILE}`} />
            <span className="muted small">
              Without Terminal: double-click the file (Keychain Access adds it), double-click “{name}”, open Trust, set
              “When using this certificate” to Always Trust, and close it with your password.
            </span>
          </li>
          {restart}
        </ol>
      );
    case "ios":
      return (
        <ol className="cert-steps">
          <li><Download /> In Safari: Allow, to download the profile.</li>
          <li>Settings › General › VPN &amp; Device Management › “{name}” › Install.</li>
          <li>Settings › General › About › Certificate Trust Settings: turn on “{name}”.</li>
          <li><strong>Reopen this page.</strong></li>
        </ol>
      );
    case "android":
      return (
        <ol className="cert-steps">
          <li><Download /></li>
          <li>
            Settings › Security &amp; privacy › More security settings › Encryption &amp; credentials › Install a
            certificate › CA certificate › Install anyway, and pick {FILE}.{" "}
            <span className="muted small">Names vary by maker: searching Settings for “CA certificate” finds it.</span>
          </li>
          {restart}
        </ol>
      );
    case "windows":
      return (
        <ol className="cert-steps">
          <li><Download /></li>
          <li>
            Double-click it › Install Certificate › Local Machine › “Place all certificates in the following store” ›
            Trusted Root Certification Authorities › Finish. Or, in PowerShell as administrator:
            <Cmd text={`certutil -addstore -f Root "$env:USERPROFILE\\Downloads\\${FILE}"`} />
          </li>
          {restart}
        </ol>
      );
    case "linux":
      return (
        <ol className="cert-steps">
          <li><Download /></li>
          <li>
            Chrome and Chromium keep their own list (needs <code>libnss3-tools</code>):
            <Cmd text={`certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n "${name}" -i ~/Downloads/${FILE}`} />
          </li>
          {restart}
        </ol>
      );
  }
}

export const SETUP_PATH = "/setup-device";

// The guide itself, as a page: in the console, and on its own when signed
// out (the sign-in screen's banner leads here).
export function CertSetupPage({ signedOut = false }: { signedOut?: boolean }) {
  const [os, setOs] = useState<Os>(detectOs);
  const { trust, reason } = useCertTrustState();
  const ca = useQuery({
    queryKey: ["ca"],
    queryFn: async () => {
      const res = await fetch("/ca.json");
      if (!res.ok) throw new Error(`The Core didn't say (${res.status})`);
      return (await res.json()) as CaInfo;
    },
    staleTime: Infinity,
  });
  return (
    <section className="cert-page">
      {signedOut && (
        <Link to="/" className="back-link"><Icon name="chevronLeft" size={16} /> Sign in</Link>
      )}
      <PageHead
        title="Set up this device"
        sub="Trust the Core's certificate once: no more warnings, and passkeys and installing the console work."
      />
      <div className="card cert-guide">
        <div className={`cert-status ${trust}`}>
          <span className="small">
            <strong>
              {trust === "trusted"
                ? "This browser trusts the Core's certificate: nothing to do here."
                : trust === "untrusted"
                  ? "This browser doesn't trust the Core's certificate yet."
                  : "Can't tell yet whether this browser trusts the Core's certificate."}
            </strong>{" "}
            <span className="muted">{reason}</span>
          </span>
          <button type="button" className="secondary small" onClick={recheckCertTrust}>Check again</button>
        </div>
        <p className="muted small">
          The Core's HTTPS certificate comes from your own nodrige CA. It only covers local names and private addresses,
          never public websites.
        </p>
        <div className="cert-os" role="tablist">
          {(Object.keys(OS_LABELS) as Os[]).map((o) => (
            <button key={o} type="button" role="tab" aria-selected={os === o} className={os === o ? "active" : ""} onClick={() => setOs(o)}>
              {OS_LABELS[o]}
            </button>
          ))}
        </div>
        <Steps os={os} ca={ca.data} />
        {isFirefox() && (
          <p className="small">
            <strong>Firefox</strong> has its own list: Settings › Privacy &amp; Security › Certificates › View Certificates ›
            Authorities › Import, and tick “Trust this CA to identify websites”.
          </p>
        )}
        <div className="cert-fp">
          <span className="small"><strong>Fingerprint (SHA-256)</strong></span>
          {ca.data ? <Cmd text={ca.data.sha256} /> : <span className="muted small">{ca.error ? ca.error.message : "Loading…"}</span>}
          <span className="muted small">
            Compare it with the one on a device that already trusts the CA (or printed by <code>cert.sh</code>). This page
            came over the connection you're checking, so it can't vouch for itself: if they differ, stop.
          </span>
        </div>
      </div>
    </section>
  );
}

// The console's banner can be minimized (the sidebar's mini panel stays);
// remembered on this device.
const MIN_KEY = "nodrige.certBannerMinimized";
const minListeners = new Set<() => void>();
const readMin = () => {
  try {
    return localStorage.getItem(MIN_KEY) === "1";
  } catch {
    return false;
  }
};
let minimized = readMin();
function setMinimized(v: boolean) {
  minimized = v;
  try {
    if (v) localStorage.setItem(MIN_KEY, "1");
    else localStorage.removeItem(MIN_KEY);
  } catch {
    /* private mode: for this page only */
  }
  for (const l of minListeners) l();
}
const useMinimized = () =>
  useSyncExternalStore(
    (l) => {
      minListeners.add(l);
      return () => minListeners.delete(l);
    },
    () => minimized
  );

// Shown while the browser refuses things because of the certificate. The
// sign-in screen's (compact) can't be minimized: it has no sidebar.
export function CertBanner({ compact = false }: { compact?: boolean }) {
  const trust = useCertTrust();
  const isMin = useMinimized();
  const { pathname } = useLocation();
  if (trust !== "untrusted" || (isMin && !compact) || pathname === SETUP_PATH) return null;
  return (
    <div className={`cert-banner ${compact ? "compact" : ""}`} role="status">
      <Icon name="key" />
      <span className="grow">
        <strong>This device doesn't trust the Core's certificate yet.</strong>{" "}
        <span className="muted small">Passkeys and installing the console need it. One-time setup.</span>
      </span>
      <Link to={SETUP_PATH} className="button">Set up this device</Link>
      {!compact && (
        <button type="button" className="icon-only subtle cert-min" onClick={() => setMinimized(true)} title="Minimize (it stays in the sidebar)" aria-label="Minimize">
          <Icon name="minimize" size={16} />
        </button>
      )}
    </div>
  );
}

// While setup is pending: the sidebar's last item (under Settings). On
// phones (no sidebar) a top-bar button once the banner is minimized.
export function CertSidePanel() {
  const trust = useCertTrust();
  if (trust !== "untrusted") return null;
  return (
    <NavLink to={SETUP_PATH} className="cert-side" title="This device doesn't trust the Core's certificate yet">
      <Icon name="key" />
      <span>Set up device</span>
    </NavLink>
  );
}

export function CertTopButton() {
  const trust = useCertTrust();
  const isMin = useMinimized();
  if (trust !== "untrusted" || !isMin) return null;
  return (
    <Link to={SETUP_PATH} className="icon-only cert-top" title="Set up this device: it doesn't trust the Core's certificate yet" aria-label="Set up this device">
      <Icon name="key" />
      <span className="cert-dot" />
    </Link>
  );
}

// A link to the setup, for messages that end with "set this device up".
export function CertGuideLink({ children = "Set up this device" }: { children?: React.ReactNode }) {
  return <Link to={SETUP_PATH} className="small">{children}</Link>;
}
