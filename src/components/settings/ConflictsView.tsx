"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, EmptyState } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import type { DupGroup, SyncIssue } from "@/lib/services/duplicates";
import { dismissSyncRow, mergeCustomers, mergeProducts, notDuplicates, retrySyncRow } from "@/lib/services/conflicts-actions";
import type { ActionResult } from "@/lib/validation/common";

type Oversold = { variation_id: number; location_id: number; product: string; variation: string; location: string; qty: string };

const TABLE_LABEL: Record<string, string> = { products: "Product", variations: "Product variation", contacts: "Contact", documents: "Bill", payments: "Payment", categories: "Category", units: "Unit", brands: "Brand" };
const where = (node: string | null) => (!node || node === "W" ? "website" : node === "L" ? "this PC" : `PC ${node}`);

/** Settings › Conflicts (docs/18 §9): merge duplicates, rows sync couldn't apply, stock below zero. */
export function ConflictsView({ groups, issues, oversold, canMergeProducts, canMergeCustomers, canAdjust }: {
  groups: DupGroup[]; issues: SyncIssue[]; oversold: Oversold[]; canMergeProducts: boolean; canMergeCustomers: boolean; canAdjust: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const { ask, confirmDialog } = useConfirm();
  const run = (fn: () => Promise<ActionResult<unknown>>, ok: string) => start(async () => {
    const r = await fn();
    if (r.ok) { toast(ok); router.refresh(); } else toast(r.error.message, "error");
  });
  const open = issues.filter((i) => !i.resolved);
  const merged = issues.filter((i) => i.resolved);
  const nothing = !groups.length && !open.length && !oversold.length;

  return (
    <div className="flex flex-col gap-4">
      {confirmDialog}
      {nothing && <EmptyState title="Nothing to look at" hint="Records made on two PCs while apart that clash show here after a sync — same product name, same customer mobile, a SKU used twice, stock sold below zero." />}

      {groups.length > 0 && (
        <Card>
          <h2 className="font-bold">Possible duplicates <Badge tone="amber">{groups.length}</Badge></h2>
          <p className="mb-2 text-[12px] text-ink-soft">Pick the one to keep and merge the others into it — stock, prices and history move to it, the others are removed. Old bills keep their lines as they were.</p>
          <ul className="flex flex-col gap-3">
            {groups.map((g) => <DupCard key={g.key} g={g} busy={busy} canMerge={g.kind === "product" ? canMergeProducts : canMergeCustomers}
              onMerge={async (keep) => {
                const others = g.items.filter((i) => i.id !== keep.id);
                const what = g.kind === "product" ? "product" : "customer";
                if (!(await ask({ title: `Merge into "${keep.name}"?`, message: `${others.map((o) => `"${o.name}"`).join(", ")} will be folded into "${keep.name}" and removed. ${g.kind === "product" ? "Their stock moves to it on a stock adjustment." : "Their bills, payments and balance move to it."} This can't be undone.`, confirmLabel: `Merge ${what}s` }))) return;
                run(async () => {
                  for (const o of others) {
                    const r = await (g.kind === "product" ? mergeProducts : mergeCustomers)({ intoId: keep.id, fromId: o.id });
                    if (!r.ok) return r;
                  }
                  return { ok: true, data: null };
                }, "Merged");
              }}
              onDismiss={() => run(() => notDuplicates({ key: g.key }), "Marked as not duplicates")} />)}
          </ul>
        </Card>
      )}

      {open.length > 0 && (
        <Card>
          <h2 className="font-bold">From sync <Badge tone="amber">{open.length}</Badge></h2>
          <p className="mb-2 text-[12px] text-ink-soft">A SKU or code used by two records got a changed one here — give it its own (or merge the two above). A record that couldn&apos;t be saved can be tried again after fixing what it clashed with, or dismissed to keep what is here.</p>
          <table className="w-full text-[12.5px]">
            <thead><tr className="text-left text-ink-soft"><th className="py-1">What</th><th>From</th><th>Problem</th><th>When</th><th /></tr></thead>
            <tbody>
              {open.map((i) => (
                <tr key={i.id} className="border-t border-line align-top">
                  <td className="py-1.5">{TABLE_LABEL[i.tbl] ?? i.tbl}{i.name && <div className="font-medium">{i.name}</div>}</td>
                  <td>{where(i.from)}</td>
                  <td>{i.kind === "renamed" ? <Badge tone="blue">SKU changed</Badge> : <Badge tone="red">not saved</Badge>} <span className="text-ink-soft">{i.error}</span></td>
                  <td className="whitespace-nowrap text-ink-soft">{new Date(i.at).toLocaleString()}</td>
                  <td className="whitespace-nowrap text-right">
                    {i.kind === "rejected" && <Button variant="secondary" disabled={busy} onClick={() => run(() => retrySyncRow({ id: i.id }), "It is applied with the next sync")}>Try again</Button>}{" "}
                    <Button variant="ghost" disabled={busy} onClick={() => run(() => dismissSyncRow({ id: i.id }), "Dismissed")}>{i.kind === "renamed" ? "Done" : "Keep this"}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {oversold.length > 0 && (
        <Card>
          <h2 className="font-bold">Sold below zero <Badge tone="red">{oversold.length}</Badge></h2>
          <p className="mb-2 text-[12px] text-ink-soft">Two counters each sold what they saw while apart, or stock was billed before it was received. Count it and adjust, or receive the purchase.</p>
          <table className="w-full text-[12.5px]">
            <thead><tr className="text-left text-ink-soft"><th className="py-1">Product</th><th>Location</th><th className="text-right">Stock</th><th /></tr></thead>
            <tbody>
              {oversold.map((o) => (
                <tr key={`${o.variation_id}:${o.location_id}`} className="border-t border-line">
                  <td className="py-1.5">{o.product}{o.variation !== "DEFAULT" && <span className="text-ink-soft"> — {o.variation}</span>}</td>
                  <td>{o.location}</td>
                  <td className="text-right font-mono text-red-700">{Number(o.qty).toString()}</td>
                  <td className="whitespace-nowrap text-right">
                    <Link className="text-brand hover:underline" href={`/inventory/history?variation=${o.variation_id}&loc=${o.location_id}`}>History</Link>
                    {canAdjust && <> · <Link className="text-brand hover:underline" href={`/inventory/adjustments/new?variation=${o.variation_id}&loc=${o.location_id}`}>Adjust</Link></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {merged.length > 0 && (
        <Card>
          <h2 className="font-bold">Taken as the same <span className="text-[12px] font-normal text-ink-soft">(last 30 days)</span></h2>
          <p className="mb-2 text-[12px] text-ink-soft">Made on two PCs with the same name — a category, unit, tax, payment method … — and kept as one. Nothing to do.</p>
          <ul className="text-[12.5px]">
            {merged.map((i) => <li key={i.id} className="border-t border-line py-1">{TABLE_LABEL[i.tbl] ?? i.tbl} <span className="font-medium">{i.name}</span> from {where(i.from)} <span className="text-ink-soft">— {new Date(i.at).toLocaleString()}</span></li>)}
          </ul>
        </Card>
      )}
    </div>
  );
}

function DupCard({ g, busy, canMerge, onMerge, onDismiss }: { g: DupGroup; busy: boolean; canMerge: boolean; onMerge: (keep: DupGroup["items"][number]) => void; onDismiss: () => void }) {
  const [keep, setKeep] = useState(g.items[0]!.id);
  return (
    <li className="rounded-md border border-line p-2">
      <div className="mb-1 flex items-center gap-2 text-[12.5px]"><Badge tone="blue">{g.kind === "product" ? "Product" : "Customer"}</Badge><span className="text-ink-soft">{g.reason}</span></div>
      <ul className="text-[12.5px]">
        {g.items.map((i) => (
          <li key={i.id} className="flex items-center gap-2 py-0.5">
            {canMerge && <input type="radio" name={g.key} checked={keep === i.id} onChange={() => setKeep(i.id)} aria-label={`Keep ${i.name}`} />}
            <Link className="font-medium text-brand hover:underline" href={g.kind === "product" ? `/products/${i.id}` : `/contacts/${i.id}`}>{i.name}</Link>
            <span className="text-ink-soft">{i.detail} · made on {where(i.origin)}</span>
            {canMerge && keep === i.id && <Badge tone="green">keep</Badge>}
          </li>
        ))}
      </ul>
      <div className="mt-2 flex gap-2">
        {canMerge && <Button disabled={busy} onClick={() => onMerge(g.items.find((i) => i.id === keep)!)}>Merge into the one kept</Button>}
        <Button variant="secondary" disabled={busy} onClick={onDismiss}>Not duplicates</Button>
      </div>
    </li>
  );
}
