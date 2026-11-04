import Link from "next/link";
import { AdminHeader, Box, Empty, Pill, Segments, Sub } from "@/components/admin/ui";
import { listDevicesAndKeys } from "@/lib/services/platform-overview";
import { fmtDateShort, fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";
const VIA: Record<string, string> = { login: "Sign-in", key: "Activation key", offline: "Offline code" };
const DAY = 86_400_000;

/** Super admin › PCs & keys: every desktop PC and activation key of every business (docs/19 §9). Remove / withdraw on the business's PCs & keys tab. */
export default async function PcsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const show = (await searchParams).show === "keys" ? "keys" : "pcs";
  const { devices, keys } = await listDevicesAndKeys();
  const activeKeys = keys.filter((k) => !k.revoked_at && k.uses < k.uses_allowed && (!k.expires_at || new Date(k.expires_at) > new Date()));
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="PCs & keys" subtitle="Desktop PCs of every business, and the activation keys made for them. Remove a PC or withdraw a key on the business's PCs & keys tab."
        actions={<Segments active={show} href={(k) => (k === "pcs" ? "/admin/pcs" : "/admin/pcs?show=keys")} items={[{ key: "pcs", label: "PCs", count: devices.filter((d) => !d.revoked_at).length }, { key: "keys", label: "Activation keys", count: activeKeys.length }]} />} />
      {show === "pcs" ? (
        <Box>
          {devices.length === 0 ? <Empty>No PC has been activated yet.</Empty> : (
            <div className="max-xl:overflow-x-auto">
              <table className="dt">
                <thead><tr><th>PC</th><th>Business</th><th>Status</th><th>Last seen</th><th>Version</th><th>Activated by</th><th>Since</th></tr></thead>
                <tbody>{devices.map((d) => {
                  const seen = d.last_seen_at ? new Date(d.last_seen_at).getTime() : 0;
                  const quiet = !d.revoked_at && Date.now() - (seen || new Date(d.created_at).getTime()) > 10 * DAY;
                  return (
                    <tr key={d.id} className={d.revoked_at ? "opacity-60" : ""}>
                      <td><b>{d.name ?? "PC"}</b>{d.node_code && <Sub>Bill series {d.node_code}{d.platform ? ` · ${d.platform}` : ""}</Sub>}</td>
                      <td><Link href={`/admin/businesses/${d.business_id}?tab=pcs`} className="font-semibold text-brand hover:underline">{d.business}</Link></td>
                      <td>{d.revoked_at ? <Pill tone="grey">Removed</Pill> : quiet ? <Pill tone="redsoft">Not seen 10+ days</Pill> : <Pill tone="blue">Active</Pill>}</td>
                      <td className="whitespace-nowrap">{d.last_seen_at ? fmtDateTime(d.last_seen_at) : "never"}</td>
                      <td>{d.app_version ?? "—"}</td>
                      <td>{VIA[d.activated_via] ?? d.activated_via}</td>
                      <td className="whitespace-nowrap">{fmtDateShort(d.created_at)}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
        </Box>
      ) : (
        <Box>
          {keys.length === 0 ? <Empty>No activation keys yet. Make one on a business&apos;s PCs &amp; keys tab.</Empty> : (
            <div className="max-xl:overflow-x-auto">
              <table className="dt">
                <thead><tr><th>Key</th><th>Business</th><th>Status</th><th className="num">Used</th><th>Expires</th><th>Note</th><th>Made</th></tr></thead>
                <tbody>{keys.map((k) => {
                  const expired = !!k.expires_at && new Date(k.expires_at) <= new Date();
                  const used = k.uses >= k.uses_allowed;
                  return (
                    <tr key={k.id} className={k.revoked_at || expired || used ? "opacity-60" : ""}>
                      <td className="font-mono">…{k.hint}</td>
                      <td><Link href={`/admin/businesses/${k.business_id}?tab=pcs`} className="font-semibold text-brand hover:underline">{k.business}</Link></td>
                      <td>{k.revoked_at ? <Pill tone="grey">Withdrawn</Pill> : expired ? <Pill tone="grey">Expired</Pill> : used ? <Pill tone="grey">Used up</Pill> : <Pill tone="blue">Ready</Pill>}</td>
                      <td className="num">{k.uses} of {k.uses_allowed}</td>
                      <td>{k.expires_at ? fmtDateShort(k.expires_at) : "never"}</td>
                      <td className="text-[13px]">{k.note ?? "—"}</td>
                      <td className="whitespace-nowrap">{fmtDateShort(k.created_at)}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
        </Box>
      )}
    </div>
  );
}
