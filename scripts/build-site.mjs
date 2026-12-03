// Assemble the checker site in site/: copy the shared modules and the runtime, build the network, copy numbers.json.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = path.join(ROOT, "site");
fs.rmSync(path.join(SITE, "lib"), { recursive: true, force: true });
fs.cpSync(path.join(ROOT, "shared"), path.join(SITE, "lib"), { recursive: true });
fs.rmSync(path.join(SITE, "runtime"), { recursive: true, force: true });
fs.cpSync(path.join(ROOT, "vendor/agentify-website/runtime"), path.join(SITE, "runtime"), { recursive: true });
fs.mkdirSync(path.join(SITE, "data"), { recursive: true });
if (fs.existsSync(path.join(ROOT, "numbers.json"))) fs.copyFileSync(path.join(ROOT, "numbers.json"), path.join(SITE, "data/numbers.json"));
const out = execFileSync(process.execPath, [path.join(ROOT, "vendor/agentify-website/scripts/build_network.mjs"), path.join(SITE, "source_checker.hocon"), "--manifest", path.join(SITE, "agent-manifest.json"), ...process.argv.slice(2)], { encoding: "utf8" });
console.log(out);
