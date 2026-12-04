import { requirePermission } from "@/lib/auth/session";
import { taxWords } from "@/lib/tax-system";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { zipStream } from "@/lib/zip";
import { ARCHIVE_MAX, archiveFileName, cleanArchiveFilter, zatcaArchiveFiles, zatcaArchiveSummary } from "@/lib/services/zatca-archive";

/**
 * GET /settings/zatca/archive?from&to&loc&unit&which — the signed bills' XML for a period as a ZIP (docs/36 L3):
 * one file per bill by shop, plus index.csv. Streamed, so a month of bills does not sit in the Worker's memory.
 */
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const session = await requirePermission("settings.business");
  const b = session.business!;
  if (!taxWords(b).zatca) return new Response("not found", { status: 404 });
  const tz = b.timeZone || "Asia/Riyadh";
  const f = cleanArchiveFilter(Object.fromEntries(new URL(req.url).searchParams));
  const sum = await zatcaArchiveSummary(b.id, tz, f);
  if (sum.tooMany) return new Response(`${sum.bills} bills — at most ${ARCHIVE_MAX.toLocaleString("en")} in one file. Pick a shorter period.`, { status: 400 });
  // who downloaded which period (the activity log)
  await logEvent(await getDb(), { businessId: b.id, userId: session.user.id, entity: "zatca", entityId: 0, action: "xml_archive",
    changes: { from: f.from || null, to: f.to || null, shop: f.loc, device: f.unit, which: f.which, bills: sum.bills } });
  return new Response(zipStream(zatcaArchiveFiles(b.id, tz, f)), { headers: {
    "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${archiveFileName(f)}"`, "Cache-Control": "no-store",
  } });
}
