import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateArtifact } from "./artifact-check.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseDuration(value) {
  const match = /^(\d+)(ms|s|m)?$/.exec(String(value).trim());
  if (!match) return 180_000;
  const amount = Number(match[1]);
  return match[2] === "m" ? amount * 60_000 : match[2] === "s" ? amount * 1000 : amount;
}

const vinextCli = join(root, "node_modules", "vinext", "dist", "cli.js");
if (!existsSync(vinextCli)) {
  console.error("vinext is unavailable. Run npm ci first.");
  process.exit(69);
}

const timeout = parseDuration(process.env.SITES_BUILD_TIMEOUT ?? "3m");
console.log("Running bounded vinext build...");
const result = spawnSync(process.execPath, [vinextCli, "build"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, WRANGLER_LOG_PATH: process.env.WRANGLER_LOG_PATH ?? ".wrangler/logs" },
  timeout,
  killSignal: "SIGTERM",
});
if (result.error) {
  if (result.error.code === "ETIMEDOUT") console.error(`Build timed out after ${timeout}ms.`);
  else console.error(result.error.message);
  process.exit(70);
}
if (result.status !== 0) process.exit(result.status ?? 1);
await validateArtifact(root);
