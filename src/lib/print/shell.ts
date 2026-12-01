import "server-only";
import type { Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { publicShop } from "@/lib/services/public-docs";
import { resolvePrint } from "@/lib/services/print-templates";
import { zatcaSettings } from "@/lib/services/zatca";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { taxWords } from "@/lib/tax-system";
import { displayTimeZone } from "@/lib/format";
import type { DocKind, Paper, PrintDoc } from "./doc";
import type { TemplateSettings } from "./settings";

/** The part of a PrintDoc the shell's header reads (blocks/a4 SellerBlock, common heading). */
export type ShellHead = Pick<PrintDoc, "kind" | "seller" | "tax" | "locale" | "flags" | "saudiKind">;

/**
 * The company's look for prints that are not invoices (docs/33 P4: job card, repair receipt, rental agreement, used
 * device slip, statements, payslip, register close): its seller block and the settings of the template it prints its
 * sales invoices with on this paper — so the logo / letterhead, header lines, colour, footer and date format match.
 */
export async function printShell(session: Session, o: { kind: DocKind; paper: Paper; locationId?: number | null }): Promise<{ head: ShellHead; s: TemplateSettings }> {
  const b = session.business!;
  const tw = taxWords(b);
  const country = businessCountry(b);
  const [shop, r] = await Promise.all([
    publicShop(b.id, { locationId: o.locationId ?? null }),
    resolvePrint(await getDb(), b, { locationId: o.locationId ?? null, kind: o.paper === "thermal" ? "pos_bill" : "sale_invoice", paper: o.paper }),
  ]);
  const z = tw.zatca ? zatcaSettings(b.settings) : null;
  const head: ShellHead = {
    kind: o.kind, tax: tw, saudiKind: null,
    locale: { currency: (b.currencyCode || country.currencyCode || "INR").toUpperCase(), symbol: b.currencySymbol || country.currencySymbol, placement: b.currencyPlacement === "after" ? "after" : "before", timeZone: b.timeZone || displayTimeZone() },
    seller: {
      name: b.name, logoUrl: b.logoUrl, branch: shop?.name && shop.name !== b.name ? shop.name : null, address: shop?.address || null,
      phone: shop?.mobile ? showPhone(shop.mobile, country) : null, email: shop?.email ?? null,
      taxLabel: b.taxLabel1 || tw.number, taxNumber: b.taxNumber1 || null, crn: z?.crn || null,
      otherIdLabel: b.taxNumber2 ? b.taxLabel2 || "Reg. no." : null, otherId: b.taxNumber2 || null,
      thermalLine: shop ? [shop.name, shop.mobile ? showPhone(shop.mobile, country) : null].filter(Boolean).join(" · ") : null,
    },
    flags: { showHsn: false, showDisc: false, showTax: false },
  };
  return { head, s: r.settings };
}
