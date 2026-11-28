import { EmptyState, PageHeader } from "@/components/ui";

/** Shown in place of the books to a user who works in some shops only: these figures are for the whole business. */
export function AllBranchesOnly({ title }: { title: string }) {
  return (
    <div>
      <PageHeader title={title} />
      <EmptyState title="These books are for the whole business" hint="They add up every shop, so they need access to all shops (location.access_all or report.view_all_locations). The reports under Reports show your own shops." />
    </div>
  );
}
