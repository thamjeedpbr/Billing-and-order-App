import "../src/lib/env/load";
import Module from "node:module";
import path from "node:path";

/**
 * pnpm db:migrate:tenants — after `pnpm db:migrate` (the control database), bring every business's own database to
 * this version (docs/20 §4). One at a time; a failure marks that business "needs attention" and the run carries on.
 * Needs DATABASE_URL (control) and DB_CRED_KEY (to open the stored addresses).
 */
// the services carry Next's "server-only" marker; outside Next it resolves to the no-op stub (however this is started)
const resolve = (Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string })._resolveFilename;
(Module as unknown as { _resolveFilename: typeof resolve })._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? path.join(__dirname, "stubs", "server-only.ts") : resolve.call(this, req, ...rest);
};

async function main() {
  const { migrateTenant, tenantsToMigrate } = await import("../src/lib/services/tenants");
  const list = await tenantsToMigrate();
  let failed = 0;
  for (const t of list) {
    const r = await migrateTenant(t.businessId);
    console.log(`business ${t.businessId}: ${r.ok ? `ok (v${r.version})` : `FAILED — ${r.error}`}`);
    if (!r.ok) failed++;
  }
  console.log(`${list.length} business database(s) checked, ${failed} failed`);
  // then every log database (docs/29 §2)
  const { logDatabasesToMigrate, migrateLogDb } = await import("../src/lib/services/log-databases");
  const logs = await logDatabasesToMigrate();
  for (const l of logs) {
    const r = await migrateLogDb(l.businessId);
    console.log(`log database ${l.businessId === 0 ? "platform" : `of business ${l.businessId}`}: ${r.ok ? `ok (v${r.version})` : `FAILED — ${r.error}`}`);
    if (!r.ok) failed++;
  }
  console.log(`${logs.length} log database(s) checked`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
