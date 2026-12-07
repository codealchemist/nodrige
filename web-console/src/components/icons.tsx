// Small line icons for the console chrome (24×24 grid, stroked).
const PATHS = {
  devices: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M10 18h4",
  configs: "M12 3l9 5-9 5-9-5z M3 13l9 5 9-5 M3 17.5l9 5 9-5",
  signOut: "M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3 M10 8l-4 4 4 4 M6 12h10",
  plus: "M12 5v14 M5 12h14",
  copy: "M9 9h10v10H9z M5 15V5h10",
  trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
  send: "M4 12l16-8-6 16-3-7z M11 13l9-9",
  chevronLeft: "M15 5l-7 7 7 7",
  chevronRight: "M9 5l7 7-7 7",
  edit: "M4 20h4L19 9l-4-4L4 16z M14 6l4 4",
  settings: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.5 7.5 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 1.7-1l2.4 1 2-3.4z",
  terminal: "M3 5h18v14H3z M7 10l3 2-3 2 M12 15h5",
  restart: "M4 12a8 8 0 1 0 2.3-5.7 M4 4v5h5",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4",
  bluetooth: "M7 7l10 10-5 5V2l5 5L7 17",
  gamepad: "M7 8h10a5 5 0 0 1 4.6 7l-.8 1.9a2.5 2.5 0 0 1-4.2.6L14.5 15h-5l-2.1 2.5a2.5 2.5 0 0 1-4.2-.6L2.4 15A5 5 0 0 1 7 8z M8 10.5v3 M6.5 12h3 M15.5 11.5h.01 M17.5 13h.01",
  minimize: "M5 12h14",
  expand: "M7 14l5-5 5 5",
  key: "M7 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M11 12h10 M17 12v3 M20 12v2",
  watch: "M9 2h6l1 4 M9 2L8 6 M9 22h6l1-4 M9 22l-1-4 M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z M12 9v3l2 1.5",
  wifi: "M2 9a15 15 0 0 1 20 0 M5 12.5a10 10 0 0 1 14 0 M8.5 16a5 5 0 0 1 7 0 M12 19.5h.01",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`icon ${className ?? ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function PageHead({ title, sub, children }: { title: React.ReactNode; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-title">
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}
