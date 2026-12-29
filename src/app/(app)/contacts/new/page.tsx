import { can, requirePermission } from "@/lib/auth/session";
import { contactFormOptions } from "@/lib/services/options";
import { ContactForm } from "@/components/contacts/ContactForm";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function NewContact({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const kind = sp.kind === "supplier" ? "supplier" : "customer";
  const session = await requirePermission(kind === "supplier" ? "contact.supplier.create" : "contact.customer.create");
  const o = await contactFormOptions(session.business!.id);
  return <ContactForm id={null} initial={null} defaultKind={kind} {...o} canSetPriceGroup={can(session, "contact.customer.set_price_group")} backTo={`/contacts/${kind}s`} />;
}
