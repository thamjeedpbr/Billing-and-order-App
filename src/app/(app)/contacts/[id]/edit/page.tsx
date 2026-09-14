import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getContact } from "@/lib/services/contacts";
import { contactFormOptions } from "@/lib/services/options";
import { PageHeader } from "@/components/ui";
import { ContactForm } from "@/components/contacts/ContactForm";

export default async function EditContact({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("contact.customer.update");
  const c = await getContact(session, Number(id));
  if (!c) notFound();
  const o = await contactFormOptions(session.business!.id);
  return <div><PageHeader title={`Edit ${c.displayName}`} /><ContactForm id={c.id} initial={c as never} defaultKind={c.kind === "supplier" ? "supplier" : "customer"} {...o} backTo={`/contacts/${c.id}`} /></div>;
}
