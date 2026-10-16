import "../src/lib/env/load";
import { migrateTenant, tenantsToMigrate } from "../src/lib/services/tenants";

/**
 * pnpm db:migrate:tenants — after `pnpm db:migrate` (the control database), bring every business's own database to
 * this version (docs/20 §4). One at a time; a failure marks that business "needs attention" and the run carries on.
 * Needs DATABASE_URL (control) and DB_CRED_KEY (to open the stored addresses).
 */
async function main() {
  const list = await tenantsToMigrate();
  let failed = 0;
  for (const t of list) {
    const r = await migrateTenant(t.businessId);
    console.log(`business ${t.businessId}: ${r.ok ? `ok (v${r.version})` : `FAILED — ${r.error}`}`);
    if (!r.ok) failed++;
  }
  console.log(`${list.length} business database(s) checked, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
