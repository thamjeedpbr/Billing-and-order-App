import { ServerHealth } from "@/components/admin/ServerHealth";
import { serverHealthView } from "@/lib/services/server-health";

export const dynamic = "force-dynamic";

/** Super admin › Server: the VPS's health (deploy/vps); on Cloudflare only the database and the job queue. */
export default async function ServerPage() {
  return <ServerHealth initial={await serverHealthView()} />;
}
