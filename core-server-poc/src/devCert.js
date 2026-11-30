// The Core's HTTPS certificate, issued by a local certificate authority that
// the Core creates once per machine (via the system `openssl` binary; dev
// tooling, not a runtime dependency, like scripts/dev-broker.js).
//
//   certs/ca-cert.pem   the CA: trust it once on each device that opens the
//                       console (it's served at /ca.crt). 10 years.
//   certs/ca-key.pem    its private key: never leaves this machine.
//   certs/dev-key.pem   the server's key.
//   certs/dev-cert.pem  the server certificate followed by the CA (a full
//                       chain), so the gateway's CORE_CA_CERT can keep
//                       pointing at this file.
//   certs/dev-cert.json what the server certificate covers, to tell when to
//                       issue a new one.
//
// The CA is limited to local names (a name constraint, enforced by macOS,
// iOS and browsers): localhost, *.local and private IPs. Even its key can't
// make a certificate your devices would accept for a public website.
//
// Made elsewhere instead (recommended for the Pi): deploy/pi/cert.sh keeps
// the CA and its key on your own computer and puts only the server key and
// certificate (and the CA certificate) here. With certs/ca-key.pem absent and
// those present, the Core uses them as they are and issues nothing.
//
// The server certificate covers localhost, <hostname>.local, CERT_HOSTNAMES
// (comma-separated, optional; only local names) and every LAN IP. When that list changes (a new IP, a renamed Pi) or it's within 30 days
// of expiring, a new one is issued from the same CA at startup, so devices
// that trust the CA see no warning and need nothing new.
//
// The Core needs HTTPS, not just web-provisioner: once the browser app is
// served over HTTPS, its fetch() calls to a plain-HTTP Core would be blocked
// as mixed content. web-provisioner/scripts/devCert.mjs is an older,
// self-signed copy (ch.2 repo separation).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const certDir = path.join(root, "certs");
export const caCertPath = path.join(certDir, "ca-cert.pem");
const caKeyPath = path.join(certDir, "ca-key.pem");
const keyPath = path.join(certDir, "dev-key.pem");
const certPath = path.join(certDir, "dev-cert.pem");
const metaPath = path.join(certDir, "dev-cert.json");

const SERVER_DAYS = 397;  // Apple rejects longer-lived server certificates
const RENEW_DAYS = 30;

export function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((addr) => addr && addr.family === "IPv4" && !addr.internal)
    .map((addr) => addr.address);
}

function openssl(args, what) {
  try {
    // openssl writes progress to stderr even on success: only show it on failure.
    return execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
  } catch (err) {
    throw new Error(`Could not ${what} (is 'openssl' installed and on PATH?): ${err.stderr?.toString() || err.message}`);
  }
}

// What the CA may vouch for (RFC 5280 name constraints): "local" covers
// local and every name under it.
export const CA_NAME_CONSTRAINTS =
  "critical,permitted;DNS:localhost,permitted;DNS:local," +
  "permitted;IP:127.0.0.0/255.0.0.0,permitted;IP:10.0.0.0/255.0.0.0," +
  "permitted;IP:172.16.0.0/255.240.0.0,permitted;IP:192.168.0.0/255.255.0.0";

const isLocalName = (n) => n === "localhost" || n === "local" || n.endsWith(".local");

function hostNames() {
  const h = os.hostname().replace(/\.local$/, "");
  const extra = (process.env.CERT_HOSTNAMES || "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of extra.filter((n) => !isLocalName(n))) {
    console.warn(`[dev-cert] CERT_HOSTNAMES: ${n} isn't a local name (.local), which this CA can't vouch for - skipped`);
  }
  return [...new Set(["localhost", `${h}.local`, ...extra.filter(isLocalName)])];
}

// Only private and loopback IPv4 addresses (the CA's constraint).
const isPrivateIp = (ip) => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

function ensureCa() {
  if (fs.existsSync(caCertPath) && fs.existsSync(caKeyPath)) return;
  const name = `nodrige local CA (${os.hostname().replace(/\.local$/, "")})`;
  console.log(`[dev-cert] creating the certificate authority "${name}"`);
  openssl(
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", caKeyPath, "-out", caCertPath,
      "-days", "3650",
      "-subj", `/CN=${name}/O=nodrige`,
      "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
      "-addext", "keyUsage=critical,keyCertSign,cRLSign",
      "-addext", `nameConstraints=${CA_NAME_CONSTRAINTS}`,
    ],
    "create the CA"
  );
  fs.chmodSync(caKeyPath, 0o600);
}

function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(metaPath, "utf8"));
  } catch {
    return null;
  }
}

// Returns { keyPath, certPath }, issuing the server certificate first if it's
// missing, out of date or about to expire.
export function ensureDevCert() {
  fs.mkdirSync(certDir, { recursive: true });
  // Issued elsewhere (deploy/pi/cert.sh): use it as it is.
  if (!fs.existsSync(caKeyPath) && [caCertPath, keyPath, certPath].every((f) => fs.existsSync(f))) {
    const end = openssl(["x509", "-in", certPath, "-noout", "-enddate"], "read the certificate").trim().split("=")[1];
    const days = Math.floor((Date.parse(end) - Date.now()) / 86_400_000);
    console.log(`[dev-cert] using the certificate from deploy/pi/cert.sh (${days} days left)`);
    if (days < RENEW_DAYS) console.warn("[dev-cert] it expires soon: run deploy/pi/cert.sh again from your computer");
    return { keyPath, certPath };
  }
  ensureCa();

  const names = hostNames();
  const ips = ["127.0.0.1", ...lanAddresses().filter(isPrivateIp)];
  const san = [...names.map((n) => `DNS:${n}`), ...ips.map((ip) => `IP:${ip}`)].join(",");
  const meta = readMeta();
  const fresh =
    meta &&
    meta.san === san &&
    meta.ca === fs.readFileSync(caCertPath, "utf8") &&
    Date.parse(meta.notAfter) - Date.now() > RENEW_DAYS * 86_400_000 &&
    fs.existsSync(keyPath) &&
    fs.existsSync(certPath);
  if (fresh) return { keyPath, certPath };

  console.log(`[dev-cert] issuing the server certificate for ${[...names, ...ips].join(", ")}`);
  const csrPath = path.join(certDir, "dev.csr");
  const extPath = path.join(certDir, "dev.ext");
  const leafPath = path.join(certDir, "dev-leaf.pem");
  openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", csrPath, "-subj", `/CN=${names[1]}`], "create a key");
  fs.writeFileSync(
    extPath,
    [
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=${san}`,
      "",
    ].join("\n")
  );
  openssl(
    [
      "x509", "-req", "-in", csrPath,
      "-CA", caCertPath, "-CAkey", caKeyPath, "-CAcreateserial",
      "-out", leafPath, "-days", String(SERVER_DAYS), "-sha256", "-extfile", extPath,
    ],
    "issue the server certificate"
  );
  const ca = fs.readFileSync(caCertPath, "utf8");
  fs.writeFileSync(certPath, fs.readFileSync(leafPath, "utf8") + ca);
  fs.chmodSync(keyPath, 0o600);
  for (const f of [csrPath, extPath, leafPath]) fs.rmSync(f, { force: true });
  const notAfter = new Date(Date.now() + SERVER_DAYS * 86_400_000).toISOString();
  fs.writeFileSync(metaPath, JSON.stringify({ san, notAfter, ca }, null, 2));
  console.log(`[dev-cert] wrote ${certPath} (until ${notAfter.slice(0, 10)})`);
  return { keyPath, certPath };
}
