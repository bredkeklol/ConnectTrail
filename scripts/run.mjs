import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] === "start" ? "start" : "dev";
const cli = mode === "start"
  ? join(root, "node_modules", "vinext", "dist", "cli.js")
  : join(root, "node_modules", "vite", "bin", "vite.js");
if (!existsSync(cli)) {
  console.error(`${mode === "start" ? "vinext" : "vite"} is unavailable. Run npm ci first.`);
  process.exit(69);
}
const child = spawn(process.execPath, mode === "start" ? [cli, "start"] : [cli], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, WRANGLER_LOG_PATH: process.env.WRANGLER_LOG_PATH ?? ".wrangler/wrangler.log" },
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
