import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";

/**
 * The three guessing caps (docs/29 §3) count security_attempts in the main database, not the system log: wrong KDS
 * station PINs (5 per device), failed desktop sign-ins (5 per login name) and failed licence activations (20 per
 * address). Each try still leaves a line in the system log. Unique IPs / names / a fresh station keep this apart from
 * other suites on the shared test database.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "cf-connecting-ip": ip, "x-forwarded-for": ip }),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

run("security attempts", () => {
  it("caps guessing from security_attempts and still logs each try", async () => {
    const sql = postgres(url!, { max: 1, onnotice: () => {} });
    const [biz] = await sql<{ id: number; loc: number }[]>`select b.id, (select id from locations l where l.business_id = b.id order by id limit 1) as loc from businesses b order by b.id limit 1`;
    const [st] = await sql<{ id: number }[]>`insert into kitchen_stations (business_id, location_id, name, display_pin) values (${biz!.id}, ${biz!.loc}, ${"T-PIN " + ip}, '4321') returning id`;
    const stationId = Number(st!.id);
    const who = `nobody-${ip}`;
    try {
      // KDS station PIN: 5 wrong tries from one device, then locked — even the right PIN
      const { verifyStationPinAction } = await import("../src/lib/services/kitchen-actions");
      for (let i = 0; i < 5; i++) expect(await verifyStationPinAction(stationId, "0000")).toMatchObject({ ok: false, error: "Incorrect PIN" });
      expect((await verifyStationPinAction(stationId, "4321")).ok).toBe(false);
      const [k] = await sql<{ tries: number; logged: number }[]>`select
        (select count(*)::int from security_attempts where entity = 'kitchen_station' and entity_id = ${stationId} and ip = ${ip}) as tries,
        (select count(*)::int from audit_logs where entity = 'kitchen_station' and entity_id = ${stationId} and action = 'pin_failed') as logged`;
      expect(k).toEqual({ tries: 5, logged: 5 });

      // desktop sign-in: 5 failures for one login name, then locked
      const { desktopSignIn } = await import("../src/lib/desktop/login");
      for (let i = 0; i < 5; i++) expect(await desktopSignIn(who, "9999", "pin")).toBe("wrong");
      expect(await desktopSignIn(who, "9999", "pin")).toBe("locked");
      const [d] = await sql<{ n: number }[]>`select count(*)::int as n from security_attempts where entity = 'desktop_login' and subject = ${who}`;
      expect(d!.n).toBe(5);

      // licence activation: 20 failures from one address, then refused; another address is fine
      const { recordFailure, tooManyFailures } = await import("../src/lib/licence/http");
      for (let i = 0; i < 20; i++) await recordFailure(ip, "key");
      expect(await tooManyFailures(ip)).toBe(true);
      expect(await tooManyFailures(`${ip}.other`)).toBe(false);
      const [l] = await sql<{ logged: number }[]>`select count(*)::int as logged from audit_logs where entity = 'licence_activation' and changes->>'ip' = ${ip}`;
      expect(l!.logged).toBe(20);
    } finally {
      await sql`delete from security_attempts where ip = ${ip} or subject = ${who}`;
      await sql`delete from audit_logs where (entity = 'kitchen_station' and entity_id = ${stationId}) or changes->>'ip' = ${ip}`;
      await sql`delete from kitchen_stations where id = ${stationId}`;
      await sql.end();
    }
  }, 60_000);
});
