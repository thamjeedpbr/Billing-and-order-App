"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, EmptyState } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import type { DupGroup, SyncIssue } from "@/lib/services/duplicates";
import { approveBillRequest, decideEditReview, dismissSyncRow, mergeCustomers, mergeProducts, notDuplicates, rejectReview, retrySyncRow, takeOverSale } from "@/lib/services/conflicts-actions";
import type { Review } from "@/lib/services/reviews";
import type { ActionResult } from "@/lib/validation/common";
import { displayTimeZone } from "@/lib/format";

type Oversold = { variation_id: number; location_id: number; product: string; variation: string; location: string; qty: string };

const TABLE_LABEL: Record<string, string> = { products: "Product", variations: "Product variation", contacts: "Contact", documents: "Bill", payments: "Payment", categories: "Category", units: "Unit", brands: "Brand" };
const where = (node: string | null) => (!node || node === "W" ? "website" : node === "L" ? "this PC" : `PC ${node}`);

/** Settings › Conflicts (docs/18 §9): merge duplicates, rows sync couldn't apply, stock below zero. */
export function ConflictsView({ groups, issues, oversold, reviews, canMergeProducts, canMergeCustomers, canAdjust, canTakeOver, canCancel }: {
  groups: DupGroup[]; issues: SyncIssue[]; oversold: Oversold[]; reviews: Review[]; canMergeProducts: boolean; canMergeCustomers: boolean; canAdjust: boolean; canTakeOver: boolean; canCancel: boolean;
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
  const nothing = !groups.length && !open.length && !oversold.length && !reviews.length;

  return (
    <div className="flex flex-col gap-4">
      {confirmDialog}
      {nothing && <EmptyState title="Nothing to look at" hint="Records made on two PCs while apart that clash show here after a sync — same product name, same customer mobile, a SKU used twice, stock sold below zero." />}

      {reviews.length > 0 && (
        <Card>
          <h2 className="font-bold">To decide <Badge tone="amber">{reviews.length}</Badge></h2>
          <p className="mb-2 text-[12px] text-ink-soft">Changed on two PCs while apart, or a bill another PC asks about. Nothing changes until someone here decides — the decision reaches every PC.</p>
          <ul className="flex flex-col gap-3">
            {reviews.map((r) => r.kind === "edit"
              ? <EditCard key={r.id} r={r} busy={busy} onSave={(take) => run(() => decideEditReview({ id: r.id, take }), take.length ? "Saved — the chosen values go to every PC" : "Kept as it is")} />
              : <BillRequestCard key={r.id} r={r} busy={busy} canTakeOver={canTakeOver} canCancel={canCancel}
                  onApprove={async () => {
                    if (r.kind === "cancel" && !(await ask({ title: `Cancel ${r.title}?`, message: `Asked by ${r.requestedBy ?? "someone"} on ${where(r.thereNode)}${r.note ? `: "${r.note}"` : ""}. Stock goes back; the money is ${r.money === "advance" ? "kept as the customer's advance" : r.money === "apply" ? "set against their other dues" : "refunded"}.`, confirmLabel: "Cancel bill" }))) return;
                    run(() => approveBillRequest({ id: r.id }), r.kind === "cancel" ? "Bill cancelled" : "Marked as done");
                  }}
                  onReject={async () => {
                    if (!(await ask({ title: r.mine ? "Refuse this request?" : "Withdraw this request?", message: r.mine ? "The bill stays as it is; the PC that asked sees it was refused." : "The request is dropped.", confirmLabel: r.mine ? "Refuse" : "Withdraw", danger: false }))) return;
                    run(() => rejectReview({ id: r.id, note: null }), r.mine ? "Refused" : "Withdrawn");
                  }}
                  onTakeOver={async () => {
                    if (!r.rowId) return;
                    if (!(await ask({ title: `Take ${r.title} over?`, message: `Only for when ${where(r.owner)} is lost, broken or switched off for long. From now on only this PC changes the bill — then cancel or edit it here as usual. If ${where(r.owner)} was still billing offline and changes it, both versions come back here to decide.`, confirmLabel: "Take over" }))) return;
                    run(() => takeOverSale({ docId: r.rowId! }), "Taken over — change it here now");
                  }} />)}
          </ul>
        </Card>
      )}

      {groups.length > 0 && (
        <Card>
          <h2 className="font-bold">Possible duplicates <Badge tone="amber">{groups.length}</Badge></h2>
          <p className="mb-2 text-[12px] text-ink-soft">Pick the one to keep and merge the others into it — stock, prices and history move to it, the others are removed. Old bills keep their lines as they were.</p>
          <ul className="flex flex-col gap-3">
            {groups.map((g) => <DupCard key={g.key} g={g} busy={busy} canMerge={g.kind === "product" ? canMergeProducts : canMergeCustomers}
              onMerge={async (keep, purge) => {
                const others = g.items.filter((i) => i.id !== keep.id);
                const what = g.kind === "product" ? "product" : "customer";
                const message = purge
                  ? `${others.map((o) => `"${o.name}"`).join(", ")} will be folded into "${keep.name}" and deleted for good. Their prices and bill lines move to "${keep.name}"; their barcodes are deleted with them. One with stock history is hidden instead (its stock moves on a stock adjustment). This can't be undone.`
                  : `${others.map((o) => `"${o.name}"`).join(", ")} will be folded into "${keep.name}" and removed. ${g.kind === "product" ? "Their stock moves to it on a stock adjustment." : "Their bills, payments and balance move to it."} This can't be undone.`;
                if (!(await ask({ title: purge ? `Merge into "${keep.name}" and delete the others?` : `Merge into "${keep.name}"?`, message, confirmLabel: purge ? "Merge and delete" : `Merge ${what}s` }))) return;
                run(async () => {
                  for (const o of others) {
                    const r = g.kind === "product" ? await mergeProducts({ intoId: keep.id, fromId: o.id, purge }) : await mergeCustomers({ intoId: keep.id, fromId: o.id });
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
                  <td className="whitespace-nowrap text-ink-soft">{new Date(i.at).toLocaleString(undefined, { timeZone: displayTimeZone() })}</td>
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
            {merged.map((i) => <li key={i.id} className="border-t border-line py-1">{TABLE_LABEL[i.tbl] ?? i.tbl} <span className="font-medium">{i.name}</span> from {where(i.from)} <span className="text-ink-soft">— {new Date(i.at).toLocaleString(undefined, { timeZone: displayTimeZone() })}</span></li>)}
          </ul>
        </Card>
      )}
    </div>
  );
}

function DupCard({ g, busy, canMerge, onMerge, onDismiss }: { g: DupGroup; busy: boolean; canMerge: boolean; onMerge: (keep: DupGroup["items"][number], purge: boolean) => void; onDismiss: () => void }) {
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
        {canMerge && <Button disabled={busy} onClick={() => onMerge(g.items.find((i) => i.id === keep)!, false)}>Merge into the one kept</Button>}
        {canMerge && g.kind === "product" && <Button variant="secondary" disabled={busy} onClick={() => onMerge(g.items.find((i) => i.id === keep)!, true)}>Merge and delete the others</Button>}
        <Button variant="secondary" disabled={busy} onClick={onDismiss}>Not duplicates</Button>
      </div>
    </li>
  );
}

const colLabel = (c: string) => { const s = c.replace(/_id$/, "").replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

/** One record changed on two nodes: per field, keep what it is now or take the other value. */
function EditCard({ r, busy, onSave }: { r: Review; busy: boolean; onSave: (take: string[]) => void }) {
  const [take, setTake] = useState<Set<string>>(new Set());
  const flip = (c: string, other: boolean) => setTake((s) => { const n = new Set(s); if (other) n.add(c); else n.delete(c); return n; });
  return (
    <li className="rounded-md border border-line p-2">
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[12.5px]">
        <Badge tone="blue">{TABLE_LABEL[r.tbl] ?? r.tbl}</Badge>
        {r.rowId && (r.tbl === "products" || r.tbl === "contacts" || r.tbl === "documents")
          ? <Link className="font-medium text-brand hover:underline" href={`/${r.tbl === "documents" ? "sales" : r.tbl}/${r.rowId}`}>{r.title}</Link>
          : <span className="font-medium">{r.title}</span>}
        <span className="text-ink-soft">changed on {where(r.hereNode)} and on {where(r.thereNode)} while apart</span>
      </div>
      {!r.mine && <p className="mb-1 text-[12px] text-accent-2">This bill belongs to {where(r.owner)} — decide it there.</p>}
      <table className="w-full text-[12.5px]">
        <thead><tr className="text-left text-ink-soft"><th className="py-1">Field</th><th>Now (from {where(r.hereNode)})</th><th>Other (from {where(r.thereNode)})</th></tr></thead>
        <tbody>
          {r.fields.map((f) => (
            <tr key={f.col} className="border-t border-line">
              <td className="py-1 text-ink-soft">{colLabel(f.col)}</td>
              <td><label className="flex items-center gap-1.5"><input type="radio" name={`${r.id}:${f.col}`} checked={!take.has(f.col)} onChange={() => flip(f.col, false)} disabled={!r.mine} />{f.hereLabel}</label></td>
              <td><label className="flex items-center gap-1.5"><input type="radio" name={`${r.id}:${f.col}`} checked={take.has(f.col)} onChange={() => flip(f.col, true)} disabled={!r.mine} />{f.thereLabel}</label></td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.mine && <div className="mt-2 flex gap-2"><Button disabled={busy} onClick={() => onSave([...take])}>{take.size ? `Save — take ${take.size} from the other` : "Keep as it is"}</Button></div>}
    </li>
  );
}

/** A bill another PC asks about: the PC that made it approves; elsewhere it waits (or the bill is taken over). */
function BillRequestCard({ r, busy, canTakeOver, canCancel, onApprove, onReject, onTakeOver }: { r: Review; busy: boolean; canTakeOver: boolean; canCancel: boolean; onApprove: () => void; onReject: () => void; onTakeOver: () => void }) {
  return (
    <li className="rounded-md border border-line p-2 text-[12.5px]">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <Badge tone={r.kind === "cancel" ? "red" : "blue"}>{r.kind === "cancel" ? "Cancel asked" : "Change asked"}</Badge>
        {r.rowId ? <Link className="font-medium text-brand hover:underline" href={`/sales/${r.rowId}`}>{r.title}</Link> : <span className="font-medium">{r.title}</span>}
        <span className="text-ink-soft">asked by {r.requestedBy ?? "someone"} on {where(r.thereNode)} · {new Date(r.createdAt).toLocaleString(undefined, { timeZone: displayTimeZone() })}</span>
      </div>
      {r.note && <p className="mb-1">“{r.note}”</p>}
      {r.kind === "cancel" && <p className="mb-1 text-ink-soft">Money paid: {r.money === "advance" ? "keep as the customer's advance" : r.money === "apply" ? "set against their other dues" : "refund"}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {r.mine ? (<>
          {r.kind === "cancel" ? canCancel && <Button variant="danger" disabled={busy} onClick={onApprove}>Cancel the bill</Button>
            : <>{r.rowId && <Link className="text-brand hover:underline" href={`/sales/${r.rowId}`}>Open the bill</Link>}<Button disabled={busy} onClick={onApprove}>Done — changed</Button></>}
          <Button variant="secondary" disabled={busy} onClick={onReject}>Refuse</Button>
        </>) : (<>
          <span className="text-ink-soft">Waiting for {where(r.owner)} — only it can change this bill.</span>
          {canTakeOver && r.rowId && <Button variant="secondary" disabled={busy} onClick={onTakeOver}>Take over</Button>}
          <Button variant="ghost" disabled={busy} onClick={onReject}>Withdraw</Button>
        </>)}
      </div>
    </li>
  );
}
