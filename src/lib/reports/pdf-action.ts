"use server";
import { z } from "zod";
import { action, AppError } from "@/lib/actions";
import { getReport } from "@/lib/reports/registry";
import { canSee, readFilters } from "@/lib/reports/run";
import type { ReportPdfData } from "@/lib/reports/types";

/**
 * "Download PDF" on a report that has a `pdf` hook: the page's own query string → the same filters the screen used →
 * the report's PDF data (drawn in the browser by lib/pdf/report-pdf.ts). Gated like CSV export, plus the report's own check.
 */
export const reportPdfData = action({
  schema: z.object({ slug: z.string().regex(/^[a-z0-9-]+$/), qs: z.string().max(2000).default("") }),
  permission: "report.export",
  run: async ({ slug, qs }, session): Promise<ReportPdfData> => {
    const report = getReport(slug);
    if (!report?.pdf || !canSee(session, report)) throw new AppError("This report has no PDF.");
    const sp = Object.fromEntries(new URLSearchParams(qs));
    const params = (await report.params?.(session)) ?? [];
    const out = await report.pdf(session, readFilters(session, report, sp, params));
    if ("error" in out) throw new AppError(out.error);
    return out;
  },
});
