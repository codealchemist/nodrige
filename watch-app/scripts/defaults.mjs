// Writes app-side/defaults.local.js: the Core address the app's settings
// start with. Not in git (your network). Nothing secret goes here: the watch
// gets its own token by pairing (the console's Watches page), never at build,
// and `zeus preview` uploads the built app to Zepp's servers.
//
//   node scripts/defaults.mjs                                 keep the file if it exists
//   node scripts/defaults.mjs --core https://192.168.0.133:7000
import fs from "node:fs";

const file = new URL("../app-side/defaults.local.js", import.meta.url);
const args = process.argv.slice(2);
const i = args.indexOf("--core");
const core = i >= 0 ? args[i + 1] : undefined;
if (fs.existsSync(file) && !core) process.exit(0);

const defaults = { coreUrl: core ?? "https://nodrige.local:7000" };
fs.writeFileSync(file, `// Made by scripts/defaults.mjs (not in git).\nexport default ${JSON.stringify(defaults, null, 2)};\n`);
console.log(`[defaults] Core address ${defaults.coreUrl}`);
