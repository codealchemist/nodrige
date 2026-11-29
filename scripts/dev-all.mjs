import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Starts everything for local development with one command, at the repo root:
//   npm run dev             core-server-poc (the Core, which itself starts the
//                           dev MQTT broker) and web-console (Vite dev server:
//                           http://localhost:5173/console/)
//   npm run dev:provision   the same plus web-provisioner (HTTPS, port 8080),
//                           only needed to set up a panel
// All inherit stdio; their log prefixes ([core]/[broker], Vite's banner,
// [web-provisioner]) keep the output apart. Ctrl-C stops them all, and if
// one exits with an error the rest are stopped too.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const children = [
  spawn("npm", ["start"], { cwd: path.join(root, "core-server-poc"), stdio: "inherit" }),
  // --clearScreen false: Vite would otherwise wipe the Core's startup log.
  spawn("npm", ["run", "dev", "--", "--clearScreen", "false"], { cwd: path.join(root, "web-console"), stdio: "inherit" }),
];
if (process.argv.includes("--provision")) {
  children.push(spawn("npm", ["run", "serve"], { cwd: path.join(root, "web-provisioner"), stdio: "inherit" }));
}

function shutdown() {
  for (const child of children) child.kill("SIGINT");
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

for (const child of children) {
  child.on("exit", (code) => {
    if (code && code !== 0) {
      console.error(`[dev-all] a child process exited with code ${code}, shutting down`);
      shutdown();
    }
  });
}
