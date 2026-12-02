import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    "worker-configuration.d.ts",
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".open-next/**",
    ".wrangler/**",
    "drizzle/**",
    "src/lib/db/migrations.generated.ts",
    // Electron shell: its own package, tsconfig and dependencies (docs/18-desktop-offline.md)
    "desktop/**",
    // generated or local-only folders (git-ignored, so CI never sees them): local lint must match CI's
    ".claude/**",
    ".next-*/**",
    "android/**",
    "dist/**",
  ]),
]);

export default eslintConfig;
