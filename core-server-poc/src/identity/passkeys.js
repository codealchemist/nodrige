// Passkeys for the web console: sign in with the device's passkey (Face ID,
// fingerprint, screen lock) instead of typing DEV_BEARER_TOKEN.
//
// Signed in with the token, the console registers a passkey for the device
// (registerRouter). Later, signing in with that passkey (publicRouter)
// returns a session token the console uses like the bearer token: random,
// stored here only as a hash, valid until 90 days after its last use, and
// ended with its passkey or by signing out.
//
// A passkey belongs to a name, not an address: browsers refuse WebAuthn on an
// IP address, so the console has to be opened at https://nodrige.local:7000
// (or localhost), over a certificate the device trusts. The name comes from
// the request; a passkey made at nodrige.local only works there.
//
// One person's console: a single user handle, every passkey is theirs.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Router } from "express";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

const FILE = path.resolve("data/passkeys.json");
const SESSION_MS = 90 * 24 * 3600 * 1000;
const CHALLENGE_MS = 5 * 60 * 1000;
const TOUCH_SAVE_MS = 3600 * 1000;  // how often a session's last use is written
const MAX_PASSKEYS = 20;

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");

function load() {
  try {
    const db = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return { userId: db.userId, credentials: db.credentials ?? [], sessions: db.sessions ?? [] };
  } catch {
    return { userId: null, credentials: [], sessions: [] };
  }
}
let db = load();
function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}
function userId() {
  if (!db.userId) {
    db.userId = b64u(crypto.randomBytes(16));
    save();
  }
  return Buffer.from(db.userId, "base64url");
}

// Pending challenges: challenge -> { kind, expires }. Each is used once.
const challenges = new Map();
function remember(challenge, kind) {
  const now = Date.now();
  for (const [c, e] of challenges) if (e.expires < now) challenges.delete(c);
  challenges.set(challenge, { kind, expires: now + CHALLENGE_MS });
}
const takeChallenge = (kind) => (challenge) => {
  const e = challenges.get(challenge);
  challenges.delete(challenge);
  return Boolean(e && e.kind === kind && e.expires > Date.now());
};

// The passkey's site (RP ID) and origin, from the address the console was
// opened at. Throws with a message for the console when that can't work.
function site(req) {
  // The console's dev server (vite, on this machine) proxies the API and says
  // where the browser really is; nobody else is trusted to.
  const local = /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress ?? "");
  const fwdHost = local && req.get("x-forwarded-host");
  if (fwdHost) {
    const proto = req.get("x-forwarded-proto") || "http";
    const name = fwdHost.replace(/:\d+$/, "");
    if (net.isIP(name)) throw new Error("Passkeys need a name, not an IP address: open the console at localhost");
    return { rpID: name, origin: `${proto}://${fwdHost}` };
  }
  const host = req.hostname;
  if (!host || net.isIP(host.replace(/^\[|\]$/g, ""))) {
    throw new Error("Passkeys need the Core's name, not its IP address: open the console at https://nodrige.local:7000");
  }
  if (req.protocol !== "https" && host !== "localhost") throw new Error("Passkeys need HTTPS");
  return { rpID: host, origin: `${req.protocol}://${req.get("host")}` };
}

// A sensible default name for a new passkey, from the browser's user agent.
function deviceName(ua = "") {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os} · ${browser}` : os;
}

// --- Sessions (used by verifyToken) ---------------------------------------------
export function sessionClaims(token) {
  if (!token || token.length < 32) return null;
  const h = hash(token);
  const s = db.sessions.find((x) => x.hash === h);
  if (!s) return null;
  const now = Date.now();
  if (now - Date.parse(s.lastUsedAt) > SESSION_MS) {
    db.sessions = db.sessions.filter((x) => x !== s);
    save();
    return null;
  }
  if (now - Date.parse(s.lastUsedAt) > TOUCH_SAVE_MS) {
    s.lastUsedAt = new Date(now).toISOString();
    save();
  }
  return { sub: "passkey", scope: ["*"], session: s.id, credentialId: s.credentialId };
}

function newSession(credentialId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = new Date().toISOString();
  const cutoff = Date.now() - SESSION_MS;
  db.sessions = db.sessions.filter((x) => Date.parse(x.lastUsedAt) > cutoff);
  db.sessions.push({ id: b64u(crypto.randomBytes(9)), hash: hash(token), credentialId, createdAt: now, lastUsedAt: now });
  save();
  return token;
}

const view = (c, req) => ({
  id: c.id,
  name: c.name,
  site: c.rpID,
  createdAt: c.createdAt,
  lastUsedAt: c.lastUsedAt ?? null,
  synced: Boolean(c.backedUp),
  current: req.identity?.credentialId === c.id,
});

// The library's messages, in the console's words where they'd puzzle.
function message(err) {
  const m = err?.message ?? String(err);
  if (/challenge/i.test(m)) return "That passkey prompt expired or was already used: try again";
  if (/origin|rp ?id/i.test(m)) return `Passkey made for another address: ${m}`;
  return m;
}
const fail = (res, err, status = 400) => res.status(status).json({ error: message(err) });

// --- Before the bearer-token check: signing in with a passkey ---------------
export function passkeyPublicRouter() {
  const r = Router();
  r.post("/auth/passkeys/login/options", async (req, res) => {
    try {
      const { rpID } = site(req);
      if (!db.credentials.some((c) => c.rpID === rpID)) return fail(res, new Error(`No passkeys for ${rpID} yet: sign in with the token and add one`), 404);
      // No allowCredentials: the browser offers the passkeys it has for this site.
      const options = await generateAuthenticationOptions({ rpID, userVerification: "preferred" });
      remember(options.challenge, "login");
      res.json(options);
    } catch (err) {
      fail(res, err);
    }
  });
  r.post("/auth/passkeys/login/verify", async (req, res) => {
    try {
      const { rpID, origin } = site(req);
      const response = req.body?.response;
      const cred = db.credentials.find((c) => c.id === response?.id && c.rpID === rpID);
      if (!cred) return fail(res, new Error("This passkey isn't registered with the Core (removed?)"), 401);
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response,
        expectedChallenge: takeChallenge("login"),
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: { id: cred.id, publicKey: Buffer.from(cred.publicKey, "base64url"), counter: cred.counter, transports: cred.transports },
      });
      if (!verified) return fail(res, new Error("Passkey not accepted"), 401);
      cred.counter = authenticationInfo.newCounter;
      cred.lastUsedAt = new Date().toISOString();
      res.json({ token: newSession(cred.id), passkey: cred.name });
    } catch (err) {
      fail(res, err, 401);
    }
  });
  return r;
}

// --- After it: managing passkeys (signed in) ----------------------------------
export function passkeyRouter() {
  const r = Router();
  r.get("/auth/passkeys", (req, res) => {
    let here = null;
    try {
      here = site(req).rpID;
    } catch (err) {
      return res.json({ passkeys: db.credentials.map((c) => view(c, req)), available: false, reason: err.message });
    }
    res.json({ passkeys: db.credentials.map((c) => view(c, req)), available: true, site: here });
  });
  r.post("/auth/passkeys/register/options", async (req, res) => {
    try {
      const { rpID } = site(req);
      if (db.credentials.length >= MAX_PASSKEYS) return fail(res, new Error(`At most ${MAX_PASSKEYS} passkeys: remove one first`));
      const options = await generateRegistrationOptions({
        rpName: "nodrige",
        rpID,
        userName: "nodrige",
        userDisplayName: "nodrige console",
        userID: userId(),
        attestationType: "none",
        // A device that already has one for this site isn't offered again.
        excludeCredentials: db.credentials.filter((c) => c.rpID === rpID).map((c) => ({ id: c.id, transports: c.transports })),
        authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
      });
      remember(options.challenge, "register");
      res.json(options);
    } catch (err) {
      fail(res, err);
    }
  });
  r.post("/auth/passkeys/register/verify", async (req, res) => {
    try {
      const { rpID, origin } = site(req);
      const { verified, registrationInfo } = await verifyRegistrationResponse({
        response: req.body?.response,
        expectedChallenge: takeChallenge("register"),
        expectedOrigin: origin,
        expectedRPID: rpID,
      });
      if (!verified) return fail(res, new Error("Passkey not accepted"));
      const { credential, credentialBackedUp } = registrationInfo;
      const name = String(req.body?.name ?? "").trim().slice(0, 40) || deviceName(req.get("user-agent"));
      const c = {
        id: credential.id,
        publicKey: b64u(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ?? [],
        rpID,
        name,
        backedUp: credentialBackedUp,
        createdAt: new Date().toISOString(),
      };
      db.credentials = [...db.credentials.filter((x) => x.id !== c.id), c];
      save();
      res.json(view(c, req));
    } catch (err) {
      fail(res, err);
    }
  });
  r.patch("/auth/passkeys/:id", (req, res) => {
    const c = db.credentials.find((x) => x.id === req.params.id);
    if (!c) return res.status(404).json({ error: "No such passkey" });
    const name = String(req.body?.name ?? "").trim().slice(0, 40);
    if (!name) return res.status(400).json({ error: "Give it a name" });
    c.name = name;
    save();
    res.json(view(c, req));
  });
  // Removing a passkey also signs out every session it started.
  r.delete("/auth/passkeys/:id", (req, res) => {
    const before = db.credentials.length;
    db.credentials = db.credentials.filter((x) => x.id !== req.params.id);
    if (db.credentials.length === before) return res.status(404).json({ error: "No such passkey" });
    db.sessions = db.sessions.filter((s) => s.credentialId !== req.params.id);
    save();
    res.status(204).end();
  });
  // Ends this session (a passkey sign-in); the bearer token has nothing to end.
  r.post("/auth/signout", (req, res) => {
    if (req.identity?.session) {
      db.sessions = db.sessions.filter((s) => s.id !== req.identity.session);
      save();
    }
    res.status(204).end();
  });
  return r;
}
