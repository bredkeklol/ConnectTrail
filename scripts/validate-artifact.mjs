import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateArtifact } from "./artifact-check.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await validateArtifact(root);
