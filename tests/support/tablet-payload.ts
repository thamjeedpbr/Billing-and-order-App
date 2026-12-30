import fs from "node:fs";
import path from "node:path";

/**
 * The tablet suites run the BUILT tablet back end (android/offline/payload, `pnpm build:android`), which isn't
 * committed and stays on disk while the code moves on. A build from before a new migration gives a tablet database
 * without it, and the suites fail far from the cause (a missing column, which is retried, which uses up the activation
 * key). So they run only when the build carries the repo's SQL files, byte for byte, and say why when they don't.
 */
export const payload = path.join(process.cwd(), "android", "offline", "payload");

const sqlFiles = (dir: string) => new Map(
  (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".sql")).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]),
);

function check() {
  if (!["host.cjs", path.join("app", "server.js")].every((f) => fs.existsSync(path.join(payload, f)))) return false;
  const repo = sqlFiles(path.join(process.cwd(), "drizzle")), packed = sqlFiles(path.join(payload, "drizzle"));
  if (repo.size === packed.size && [...repo].every(([f, text]) => packed.get(f) === text)) return true;
  process.stderr.write("Tablet tests skipped: android/offline/payload is older than drizzle/ — run `pnpm build:android`\n"); // console output of a skipped file is not shown
  return false;
}

export const built = check();
