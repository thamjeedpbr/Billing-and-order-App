import { requireSession } from "@/lib/auth/session";

export default async function Dashboard() {
  const s = await requireSession();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Dashboard</h1>
      <p className="text-stone-600">Signed in as {s.user.firstName} · {s.permissions.size} permissions · {s.locationIds.length} locations</p>
      <p className="text-sm text-stone-500">Phase 0 shell. Widgets arrive in Phase 4 (docs/modules/dashboard.md).</p>
    </div>
  );
}
