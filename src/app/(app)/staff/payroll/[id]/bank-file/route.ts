import { NextResponse } from "next/server";
import { getSession, can } from "@/lib/auth/session";
import { bankFile } from "@/lib/services/bank-file";
import { BANK_FILE_FORMATS, type BankFileFormat } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";

/** docs/32 H4 — download the bank / WPS salary file of an approved run (`?format=ae_sif|sa_csv|in_neft|csv`). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || !can(session, "hrm.payroll.pay")) return new NextResponse("Forbidden", { status: 403 });
  const format = new URL(req.url).searchParams.get("format") as BankFileFormat;
  if (!BANK_FILE_FORMATS.includes(format)) return new NextResponse("Pick a format", { status: 400 });
  const text = (m: string, status = 422) => new NextResponse(m, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  try {
    const res = await bankFile(session, Number((await ctx.params).id), format);
    if ("error" in res) return text(res.error);
    return new NextResponse(res.body, { headers: { "content-type": `${res.type}; charset=utf-8`, "content-disposition": `attachment; filename="${res.filename}"`, "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof AppError) return text(e.message);
    throw e;
  }
}
