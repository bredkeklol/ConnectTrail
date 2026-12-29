import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const files = readdirSync(join(root, "tests"))
  .filter(file => /\.test\.(?:mjs|cjs)$/.test(file))
  .sort()
  .map(file => join("tests", file));
// Node 22.13 needs the explicit flag to import the .ts modules under test.
const typeStrippingFlag = process.features.typescript ? [] : ["--experimental-strip-types"];
const result = spawnSync(process.execPath, [...typeStrippingFlag, "--test", ...files], { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
