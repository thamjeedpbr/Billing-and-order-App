import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { fmtDateTime } from "@/lib/format";
import { limitDefaults } from "@/lib/services/db-size";
import { MainDatabaseSize } from "./MainDatabaseSize";

/** The main database's size and limits, read on the server (owner 0 = the control database). */
export async function MainDatabaseSection({ owner, canMove }: { owner: number; canMove: boolean }) {
  const control = await getControlDb();
  const [[z], [l], d] = await Promise.all([
    control.select().from(s.databaseSizes).where(eq(s.databaseSizes.businessId, owner)),
    control.select({ status: s.logDatabases.status }).from(s.logDatabases).where(eq(s.logDatabases.businessId, owner)),
    limitDefaults(),
  ]);
  const t = z?.lastTrim;
  return (
    <MainDatabaseSize s={{
      owner, mainBytes: z?.mainBytes ?? null, estimated: z?.mainEstimated ?? false, logBytes: z?.logBytes ?? null, checkedAt: z?.checkedAt ? fmtDateTime(z.checkedAt) : null,
      limitMb: z?.limitMb ?? null, logLimitMb: z?.logLimitMb ?? null, defaultLimitMb: d.mainLimitMb, defaultLogLimitMb: d.logLimitMb, keepDays: d.logKeepDays,
      lastTrim: t ? `${fmtDateTime(t.at)} — ${t.lines.toLocaleString("en-IN")} lines (${t.before}), about ${Math.round(t.bytes / 1024 / 1024)} MB` : null,
      logHere: !l || l.status === "stopped", canMove,
    }} />
  );
}
