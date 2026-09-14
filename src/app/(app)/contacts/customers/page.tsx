import { ContactList } from "@/components/contacts/ContactList";
import type { SP } from "@/components/crud/SimpleCrudPage";
export default function Page({ searchParams }: { searchParams: SP }) { return <ContactList kind="customer" searchParams={searchParams} />; }
