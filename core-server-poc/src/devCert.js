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
// The server certificate covers localhost, this machine's hostname and
// <hostname>.local, CERT_HOSTNAMES (comma-separated, optional) and every LAN
// IP. When that list changes (a new IP, a renamed Pi) or it's within 30 days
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

function hostNames() {
  const h = os.hostname().replace(/\.local$/, "");
  const extra = (process.env.CERT_HOSTNAMES || "").split(",").map((s) => s.trim()).filter(Boolean);
  return [...new Set(["localhost", h, `${h}.local`, ...extra])];
}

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
  ensureCa();

  const names = hostNames();
  const ips = ["127.0.0.1", ...lanAddresses()];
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
