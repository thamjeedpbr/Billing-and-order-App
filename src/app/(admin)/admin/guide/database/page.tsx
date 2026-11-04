import { AdminHeader } from "@/components/admin/ui";
import { DatabaseGuide } from "@/components/admin/DatabaseGuide";

export const metadata = { title: "Database setup guide" };

/** Super admin › Guide: getting a PostgreSQL address for a business (Supabase, own server) — docs/20. */
export default function DatabaseGuidePage() {
  return (
    <div>
      <AdminHeader title="Database setup guide" subtitle="How to get a PostgreSQL address for a business, and where it goes" />
      <DatabaseGuide />
    </div>
  );
}
