import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { buildExport } from "@/lib/services/scales";

/**
 * GET /scales/export?scale=<id> — one scale's import file (its layout, items, prices); ?preset=csv|semicolon|tab|fixed
 * — every scale item in a ready-made layout. docs/35 §Export.
 */
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const session = await requirePermission("scales.send");
  const u = new URL(req.url);
  const scaleId = Number(u.searchParams.get("scale")) || null;
  try {
    const f = await buildExport(session, { scaleId, preset: u.searchParams.get("preset") });
    // a BOM so Excel opens names in other scripts correctly; scale software that minds it uses the txt layouts
    const body = f.name.endsWith(".csv") ? `﻿${f.content}` : f.content;
    return new Response(body, { headers: {
      "Content-Type": f.name.endsWith(".csv") ? "text/csv; charset=utf-8" : "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${f.name.replace(/"/g, "")}"`, "Cache-Control": "no-store",
    } });
  } catch (e) {
    if (e instanceof AppError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
