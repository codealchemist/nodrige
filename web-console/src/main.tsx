import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, NavLink, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getToken, setToken } from "./lib/api";
import { LiveProvider, useLive } from "./lib/live";
import { DevicesPage } from "./pages/Devices";
import { DevicePage } from "./pages/Device";
import { ConfigsPage } from "./pages/Configs";
import { ConfigEditPage } from "./pages/ConfigEdit";
import { SettingsPage } from "./pages/Settings";
import { LogsPage } from "./pages/Logs";
import { ControllersPage } from "./pages/Controllers";
import { Icon } from "./components/icons";
import "@fontsource/montserrat/600.css";
import "@fontsource/montserrat/700.css";
import "./styles.css";
import { ShortcutHelp } from "./lib/shortcuts";

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });

function Login({ onDone }: { onDone: () => void }) {
  const [token, setValue] = useState("");
  return (
    <div className="login-wrap">
      <div className="login">
        <img className="login-logo" src={`${import.meta.env.BASE_URL}logo.png`} alt="" />
        <h1>nodrige console</h1>
        <p className="muted small">
          Enter the Core's access token: <code>DEV_BEARER_TOKEN</code> in the Core's <code>.env</code>.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setToken(token.trim());
            onDone();
          }}
        >
          <input type="password" autoFocus value={token} onChange={(e) => setValue(e.target.value)} placeholder="Access token" aria-label="Access token" />
          <button type="submit" disabled={!token.trim()}>Sign in</button>
        </form>
      </div>
    </div>
  );
}

// Tap it for the live connection's recent events (why it's offline).
function LiveBadge() {
  const { connected, events } = useLive();
  const [open, setOpen] = useState(false);
  return (
    <span className="live-wrap">
      <button
        type="button"
        className={`live ${connected ? "on" : "off"}`}
        title={connected ? "Receiving live updates from the Core" : "Not connected to the Core's live feed"}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="live-dot" />
        {connected ? "Live" : "Offline"}
      </button>
      {open && (
        <div className="live-events" role="dialog" aria-label="Live connection" onClick={() => setOpen(false)}>
          <strong>{connected ? "Receiving live updates" : "Not connected to the live feed"}</strong>
          {events.length ? events.map((e, i) => <div key={i} className="mono small">{e}</div>) : <div className="muted small">No events yet</div>}
        </div>
      )}
    </span>
  );
}

const signOut = () => {
  setToken("");
  location.reload();
};

function Shell() {
  const logo = `${import.meta.env.BASE_URL}logo.png`;
  return (
    <LiveProvider>
      <div className="shell">
        {/* Phones: top bar here, the nav below turns into a bottom tab bar. */}
        <header className="topbar">
          <Link to="/" className="brand" aria-label="nodrige home"><img src={logo} alt="" />nodrige</Link>
          <span className="grow" />
          <LiveBadge />
          <button className="icon-only" onClick={signOut} title="Sign out" aria-label="Sign out"><Icon name="signOut" /></button>
        </header>
        <nav className="side">
          <Link to="/" className="brand" aria-label="nodrige home"><img src={logo} alt="" />nodrige</Link>
          <NavLink to="/devices"><Icon name="devices" /><span>Devices</span></NavLink>
          <NavLink to="/configs"><Icon name="configs" /><span>Configs</span></NavLink>
          <NavLink to="/controllers"><Icon name="gamepad" /><span>Controllers</span></NavLink>
          <NavLink to="/logs"><Icon name="terminal" /><span>Logs</span></NavLink>
          <NavLink to="/settings"><Icon name="settings" /><span>Settings</span></NavLink>
          <div className="side-foot">
            <LiveBadge />
            <button className="link" onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "?" }))}>
              <kbd>?</kbd> Shortcuts
            </button>
            <button className="link" onClick={signOut}><Icon name="signOut" size={16} /> Sign out</button>
            <span className="muted small">Console v{__APP_VERSION__}</span>
          </div>
        </nav>
        <main>
          <Routes>
            <Route path="/" element={<Navigate to="/devices" replace />} />
            <Route path="/devices" element={<DevicesPage />} />
            <Route path="/devices/:id" element={<DevicePage />} />
            <Route path="/configs" element={<ConfigsPage />} />
            <Route path="/configs/:id" element={<ConfigEditPage />} />
            <Route path="/settings/:section?" element={<SettingsPage />} />
            <Route path="/logs" element={<LogsPage />} />
            <Route path="/controllers" element={<ControllersPage />} />
          </Routes>
        </main>
        <ShortcutHelp />
      </div>
    </LiveProvider>
  );
}

function App() {
  const [signedIn, setSignedIn] = useState(Boolean(getToken()));
  return signedIn ? <Shell /> : <Login onDone={() => setSignedIn(true)} />;
}

// Installable app: the service worker caches the console itself (public/sw.js).
// Browsers only allow it on a trusted HTTPS origin (or localhost): with a
// certificate warning clicked through, registration fails and the console
// just isn't installable.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((err) => console.warn("[sw]", err.message));
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename="/console">
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>
);
