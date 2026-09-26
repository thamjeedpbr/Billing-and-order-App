"use client";
import { AsyncSelect } from "@/components/ui/AsyncSelect";
import type { LookupOption } from "@/lib/lookups";

/** "Paid to" and staff pickers for the expense list's GET filter form (values post as `contact` / `user`). */
export function ExpenseFilterPickers({ contact, user }: { contact: LookupOption | null; user: LookupOption | null }) {
  return (<>
    <AsyncSelect source="contacts" params={{ kind: "any" }} name="contact" defaultValue={contact} placeholder="Any paid to" searchPlaceholder="Supplier / customer…" aria-label="Paid to" className="!w-48" />
    <AsyncSelect source="users" name="user" defaultValue={user} placeholder="Any staff" searchPlaceholder="Staff name…" aria-label="Staff" className="!w-40" />
  </>);
}
