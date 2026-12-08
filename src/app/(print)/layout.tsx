import { cookies } from "next/headers";
import { getSession } from "@/lib/auth/session";
import { PrintPreviewDefault } from "@/components/print/auto-print";
import { businessPrintPreview, PRINT_PREVIEW_COOKIE, resolvePrintPreview } from "@/lib/print/preview-pref";

/** Bare layout for printable / public documents (receipts, statements): no app chrome. Auth is enforced per page. */
export default async function PrintLayout({ children }: { children: React.ReactNode }) {
  // "Show print preview" (lib/print/preview-pref.ts): this device's choice, else the business's; a public page has no business
  const device = (await cookies()).get(PRINT_PREVIEW_COOKIE)?.value;
  const on = device === "1" || device === "0" ? resolvePrintPreview(device, false) : businessPrintPreview((await getSession().catch(() => null))?.business?.settings);
  return <div className="min-h-screen bg-[#e5e7eb] py-4"><PrintPreviewDefault on={on}>{children}</PrintPreviewDefault></div>;
}
