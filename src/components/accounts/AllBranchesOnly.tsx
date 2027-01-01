import { EmptyState, PageHeader } from "@/components/ui";

/** Shown in place of the books to a user who works in some shops only: these figures are for the whole business. */
export function AllBranchesOnly({ title }: { title: string }) {
  return (
    <div>
      <PageHeader title={title} />
      <EmptyState title="These books are for the whole business" hint="They add up every shop, so they need access to all of them: an Admin can tick every shop on your user (Settings › Users). The reports under Reports show your own shops." />
    </div>
  );
}
