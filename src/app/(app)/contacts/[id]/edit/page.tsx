import { notFound } from "next/navigation";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
import { getContact } from "@/lib/services/contacts";
import { contactFormOptions } from "@/lib/services/options";
import { ContactForm } from "@/components/contacts/ContactForm";

export default async function EditContact({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  const c = await getContact(session, Number(id));
  if (!c) notFound();
  // the same keys the save checks: a supplier needs supplier.update, a customer customer.update, "both" needs both
  const need = c.kind === "both" ? ["contact.customer.update", "contact.supplier.update"] : [c.kind === "supplier" ? "contact.supplier.update" : "contact.customer.update"];
  const missing = need.find((k) => !can(session, k));
  if (missing) throw new ForbiddenError(missing);
  const o = await contactFormOptions(session.business!.id);
  return <ContactForm id={c.id} initial={c as never} defaultKind={c.kind === "supplier" ? "supplier" : "customer"} {...o} canSetPriceGroup={can(session, "contact.customer.set_price_group")} backTo={`/contacts/${c.id}`} />;
}
