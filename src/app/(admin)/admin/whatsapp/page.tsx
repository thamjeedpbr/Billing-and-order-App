import Link from "next/link";
import { AdminHeader, Box, Empty, Pill, Segments, Sub } from "@/components/admin/ui";
import { whatsappOverview } from "@/lib/services/whatsapp-admin";
import { fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;
type Row = Awaited<ReturnType<typeof whatsappOverview>>[number];
const problem = (r: Row) => r.status !== "connected" || Boolean(r.lastError);
const FILTERS = [
  { key: "all", label: "All", test: () => true },
  { key: "quikpair", label: "Quikpair", test: (r: Row) => r.provider === "quikpair" },
  { key: "meta", label: "Meta", test: (r: Row) => r.provider === "meta" },
  { key: "problems", label: "Problems", test: problem },
] as const;

/** Super admin › WhatsApp (docs/31 §B8): every connected number, so a broken connection stands out. */
export default async function WhatsappAdminPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const f = FILTERS.find((x) => x.key === sp.show) ?? FILTERS[0];
  const rows = await whatsappOverview();
  const shown = rows.filter(f.test);
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="WhatsApp" subtitle="Numbers connected for businesses. A business's number is connected on its WhatsApp tab." />
      <Box title={<>Numbers<span className="ml-auto"><Segments active={f.key} href={(k) => (k === "all" ? "/admin/whatsapp" : `/admin/whatsapp?show=${k}`)}
        items={FILTERS.map((x) => ({ key: x.key, label: x.label, count: rows.filter(x.test).length }))} /></span></>}>
        {shown.length === 0 ? <Empty>{rows.length ? "None here." : "No business has a WhatsApp number connected yet. Open a business › WhatsApp to connect one."}</Empty> : (
          <div className="overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Business</th><th>Number</th><th>Provider</th><th>Status</th><th>Last event</th></tr></thead>
              <tbody>{shown.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/admin/businesses/${r.businessId}?tab=whatsapp`} className="font-semibold text-brand hover:underline">{r.business ?? `Business #${r.businessId}`}</Link><Sub>#{r.businessId}</Sub></td>
                  <td>{r.number ?? "—"}</td>
                  <td>{r.provider === "quikpair" ? "Quikpair" : r.provider === "meta" ? "Meta" : r.provider}</td>
                  <td>{problem(r) ? <Pill tone="redsoft">{r.status === "connected" ? "Problem" : "Error"}</Pill> : !r.lastEventAt && r.provider === "meta" ? <Pill tone="grey">Waiting</Pill> : <Pill tone="blue">Connected</Pill>}
                    {r.lastError ? <Sub red>{r.lastError}</Sub> : !r.lastEventAt && r.provider === "meta" ? <Sub>No event yet — paste the URL in the Meta app</Sub> : null}</td>
                  <td className="whitespace-nowrap">{r.lastEventAt ? fmtDateTime(r.lastEventAt) : <span className="text-ink-soft">—</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Box>
    </div>
  );
}
