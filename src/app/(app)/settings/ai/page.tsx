import { headers } from "next/headers";
import { can, requirePermission } from "@/lib/auth/session";
import { Alert, PageHeader } from "@/components/ui";
import { isDesktop } from "@/lib/runtime";
import { listAiConnections } from "@/lib/services/ai-connections";
import { AiConnectorsPanel } from "@/components/settings/AiConnectorsPanel";

/** Settings › AI assistants (docs/26): the connector address, personal tokens, and connected assistants. Website only. */
export const dynamic = "force-dynamic";
export default async function AiAssistantsPage() {
  const session = await requirePermission("ai.connect");
  if (isDesktop()) return <div><PageHeader title="AI assistants" /><Alert tone="info">Connect AI assistants from the website: Settings › AI assistants.</Alert></div>;
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const manage = can(session, "ai.manage");
  const [mine, everyone] = await Promise.all([listAiConnections(session, false), manage ? listAiConnections(session, true) : Promise.resolve(null)]);
  return (
    <div>
      <PageHeader title="AI assistants" subtitle="Let Claude, ChatGPT and other AI apps look things up and answer questions as you — with your permissions, never more" />
      <AiConnectorsPanel connectorUrl={`${origin}/mcp`} mine={mine} everyone={everyone?.filter((c) => c.userId !== session.user.id) ?? null} />
    </div>
  );
}
