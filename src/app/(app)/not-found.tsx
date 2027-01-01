import { EmptyState, LinkButton } from "@/components/ui";
import { PhoneBar } from "@/components/ui/PhoneBar";

/** A page or record that is not there (or not for this user): inside the app's own frame, with a way back. */
export default function NotFound() {
  return (
    <div>
      <PhoneBar back="/dashboard" title="Not found" className="-mx-3 -mt-3 mb-3" />
      <EmptyState title="This page is not here" hint="It may have been removed, or you may not have permission to open it." action={<LinkButton href="/dashboard" variant="primary">Home</LinkButton>} />
    </div>
  );
}
