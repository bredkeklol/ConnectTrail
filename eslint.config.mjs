import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // The existing client screens are written in a legacy effect-driven style.
      // These React Compiler rules flag that entire pattern rather than defects.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/purity": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
    },
  },
  {
    files: ["app/page.tsx"],
    rules: {
      // Media sources are runtime URLs (R2 photos, blob previews, map tiles, avatars);
      // the next/image optimizer is not available on the Cloudflare Workers runtime.
      "@next/next/no-img-element": "off",
    },
  },
  {
    files: ["tests/**/*.cjs", "tests/**/*.mjs"],
    rules: {
      // Tests transpile TypeScript sources through a vm module and mock CommonJS imports.
      "@typescript-eslint/no-require-imports": "off",
      "@next/next/no-assign-module-variable": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "dist/**",
    ".sites-runtime/**",
    ".wrangler/**",
  ]),
]);

export default eslintConfig;
