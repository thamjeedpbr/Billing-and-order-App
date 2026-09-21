import { defineConfig } from "vitest/config";
import path from "node:path";
// "server-only" is a Next.js build marker; tests load services directly, so it resolves to the same no-op stub the CLI probes use.
export default defineConfig({ test: { include: ["tests/**/*.test.ts"] }, resolve: { alias: { "@": path.resolve(__dirname, "src"), "server-only": path.resolve(__dirname, "scripts/stubs/server-only.ts") } } });
