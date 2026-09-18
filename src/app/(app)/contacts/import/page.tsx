import { requirePermission } from "@/lib/auth/session";
import { ImportWizard } from "@/components/contacts/ImportWizard";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { str } from "@/lib/list-params";

/** modules/contacts.md — /contacts/import: upload → map columns → preview + errors → import → problem rows download. */
export default async function ContactImportPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const kind = str(sp, "kind") === "supplier" ? "supplier" : "customer";
  await requirePermission("contact.import");
  await requirePermission(kind === "supplier" ? "contact.supplier.create" : "contact.customer.create");
  return <ImportWizard kind={kind} />;
}
