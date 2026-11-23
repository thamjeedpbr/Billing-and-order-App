import { fmtDateTime } from "@/lib/format";
import { logDatabaseState } from "@/lib/services/log-databases";
import { limitDefaults } from "@/lib/services/db-size";
import { LogDatabaseBox } from "./LogDatabaseBox";

/** The Log database box with its numbers read on the server (owner: a business id, or 0 = the platform). */
export async function LogDatabaseSection({ owner }: { owner: number }) {
  const [s, d] = await Promise.all([logDatabaseState(owner), limitDefaults()]);
  return (
    <LogDatabaseBox state={{
      ...s,
      row: s.row && { host: s.row.host, status: s.row.status, schemaVersion: s.row.schemaVersion, lastError: s.row.lastError, lastErrorAt: s.row.lastErrorAt ? fmtDateTime(s.row.lastErrorAt) : null, since: fmtDateTime(s.row.createdAt),
        limitMb: s.row.limitMb, keepDays: s.row.keepDays, exportBeforeTrim: s.row.exportBeforeTrim, full: s.row.full, defaultLimitMb: d.logLimitMb },
      log: s.log && { ...s.log, oldest: s.log.oldest ? fmtDateTime(s.log.oldest) : null, newest: s.log.newest ? fmtDateTime(s.log.newest) : null },
    }} />
  );
}
