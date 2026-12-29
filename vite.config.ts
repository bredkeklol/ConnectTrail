import vinext from "vinext";
import { defineConfig, loadEnv } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const d1DatabaseId = env.CLOUDFLARE_D1_DATABASE_ID?.trim() || SITE_CREATOR_PLACEHOLDER_DATABASE_ID;
  const d1DatabaseName = env.CLOUDFLARE_D1_DATABASE_NAME?.trim() || "site-creator-d1";
  const r2BucketName = env.CLOUDFLARE_R2_BUCKET_NAME?.trim() || "site-creator-r2";
  const workerName = env.CLOUDFLARE_WORKER_NAME?.trim();

  const localBindingConfig = {
    ...(workerName ? { name: workerName } : {}),
    main: "./worker/index.ts",
    compatibility_flags: ["nodejs_compat"],
    triggers: { crons: ["0 3 * * *"] },
    d1_databases: d1
      ? [
          {
            binding: d1,
            database_name: d1DatabaseName,
            database_id: d1DatabaseId,
            migrations_dir: "../../drizzle",
          },
        ]
      : [],
    r2_buckets: r2
      ? [
          {
            binding: r2,
            bucket_name: r2BucketName,
          },
        ]
      : [],
  };

  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      host: "0.0.0.0",
      allowedHosts: ["terminal.local"],
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        config: localBindingConfig,
      }),
    ],
  };
});
