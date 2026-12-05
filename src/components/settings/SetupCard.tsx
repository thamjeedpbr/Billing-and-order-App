import { Badge, Card } from "@/components/ui";

/**
 * Settings › Business › Setup (docs/18 §0): how this business holds its data. Read-only: it follows from the PCs
 * (lib/platform/running-setup.ts) — on the website from the PCs that sync with it, on a PC from whether it syncs.
 */
export type SetupMode = "cloud" | "offline_hub" | "hub_sync" | "per_pc" | "direct";
const MODES: Array<{ key: SetupMode; title: string; body: string; ready: boolean }> = [
  { key: "cloud", title: "Cloud", body: "Everything on the website. Every counter needs the internet.", ready: true },
  { key: "offline_hub", title: "A · Offline hub", body: "One PC in the shop holds the data — no internet needed. Other PCs, tablets and phones open the hub over the shop Wi-Fi.", ready: true },
  { key: "hub_sync", title: "B · Hub + cloud sync", body: "Like A, and the hub syncs with the website whenever the internet is up. The shop keeps billing when it is down.", ready: true },
  { key: "per_pc", title: "C · Every PC + cloud sync", body: "Every PC has its own copy and keeps billing alone; bills are saved on that PC and sync when the internet is back.", ready: true },
  { key: "direct", title: "D · Direct to own database", body: "Every PC works straight on the business's own database, shared with the website — nothing to sync. Needs the internet.", ready: true },
];

export function SetupCard({ current, nodeCode }: { current: SetupMode; nodeCode: string | null }) {
  return (
    <Card className="mt-4 flex flex-col gap-3">
      <div>
        <h2 className="font-bold">Setup</h2>
        <p className="text-[12px] text-ink-soft">How this business keeps its data. {nodeCode ? <>This PC is node <span className="font-mono font-semibold">{nodeCode}</span> — its bill numbers read INV/26-27/{nodeCode}/0001.</> : null}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {MODES.map((m) => (
          <div key={m.key} className={`rounded-md border p-3 ${m.key === current ? "border-brand bg-brand-soft" : "border-line"}`}>
            <div className="flex items-center gap-2 text-[13px] font-semibold">{m.title}{m.key === current && <Badge tone="blue">current</Badge>}{!m.ready && <Badge>soon</Badge>}</div>
            <p className="mt-1 text-[12px] text-ink-soft">{m.body}</p>
          </div>
        ))}
      </div>
      <p className="text-[11.5px] text-ink-soft">This follows from your PCs. To move to B or C: we switch on cloud sync for your business, then install the desktop app on the shop PC, choose &ldquo;This PC&rdquo; and activate it — it downloads the business and keeps in step with the website (B when it is shared on the shop Wi-Fi, C when every PC keeps its own copy). Moving a business that started offline (A) onto the website is done by us from its backup.</p>
    </Card>
  );
}
