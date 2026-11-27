"use client";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import type { BoardCard } from "@/lib/services/repair";
import type { LiveChannel } from "@/lib/live";
import { useCoalesced, useLiveUpdates } from "@/lib/live-client";
import { assignTechnicianAction, boardCardsAction, changeStatusAction } from "@/app/(app)/repairs/actions";
import { Badge } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { deviceName } from "./status";
import { displayTimeZone } from "@/lib/format";

const age = (iso: string) => {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 24 ? `${Math.round(h)} h` : `${Math.round(h / 24)} d`;
};
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });

/**
 * Live: a job changing at one of the user's locations pings its `repairs-…` topic (services/repair-live.ts) and the board
 * refetches its cards through `boardCardsAction` (the user's own scope). With no live channel set up it polls instead.
 */
export function RepairBoard({ cards: initial, columns, canMove, canAssign, users, sym, channels = [], tech = "" }: {
  cards: BoardCard[]; columns: Array<{ key: string; label: string }>; canMove: boolean; canAssign: boolean; users: Array<{ id: number; name: string }>; sym: string;
  channels?: LiveChannel[]; tech?: string;
}) {
  const [pending, start] = useTransition();
  const [cards, setCards] = useState(initial);
  const [over, setOver] = useState<string | null>(null);
  // a refresh brings new cards from the server: take them (state adjusted during render, no effect)
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) { setSeen(initial); setCards(initial); }
  const refetch = useCoalesced(async () => { const r = await boardCardsAction({ tech }); if (r.ok) setCards(r.data); });
  // no live channel: poll while visible (the board hangs on a screen in the workshop); live channels poll slowly themselves
  useEffect(() => {
    if (channels.length) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void refetch(); }, 30_000);
    return () => clearInterval(t);
  }, [channels.length, refetch]);

  const move = (id: number, to: string) => {
    const card = cards.find((c) => c.id === id);
    if (!card || card.status === to) return;
    setCards((cs) => cs.map((c) => (c.id === id ? { ...c, status: to as BoardCard["status"] } : c)));   // optimistic
    start(async () => {
      const r = await changeStatusAction({ jobId: id, to: to as BoardCard["status"] });
      if (!r.ok) { toast(r.error.message, "error"); void refetch(); return; }
      toast(`${card.jobNo}: ${columns.find((c) => c.key === to)?.label ?? to}`);
      void refetch();
    });
  };
  const assign = (id: number, technicianId: string) => start(async () => {
    const r = await assignTechnicianAction({ jobId: id, technicianId: technicianId || null });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast("Technician set"); void refetch();
  });

  return (
    <div className="flex gap-2 overflow-x-auto pb-2" aria-busy={pending}>
      {channels.map((c) => <Live key={c.topic} channel={c} onChange={refetch} />)}
      {columns.map((col, ci) => {
        const list = cards.filter((c) => c.status === col.key);
        return (
          <section key={col.key} className={`flex w-[260px] shrink-0 flex-col rounded-[10px] border bg-zebra ${over === col.key ? "border-accent" : "border-line"}`}
            onDragOver={(e) => { if (canMove) { e.preventDefault(); setOver(col.key); } }} onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); setOver(null); const id = Number(e.dataTransfer.getData("text/plain")); if (id) move(id, col.key); }}>
            <h2 className="flex items-center justify-between border-b border-line px-3 py-2 text-[13.5px] font-semibold">{col.label}<span className="text-ink-soft">{list.length}</span></h2>
            <div className="flex min-h-24 flex-col gap-2 p-2">
              {list.map((c) => (
                <article key={c.id} draggable={canMove} onDragStart={(e) => e.dataTransfer.setData("text/plain", String(c.id))}
                  className={`rounded-lg border bg-white p-2 text-[13px] shadow-sm ${c.overdue ? "border-red-300" : "border-line"} ${canMove ? "cursor-grab" : ""}`}>
                  <div className="flex items-center gap-1.5">
                    <Link href={`/repairs/${c.id}`} className="font-semibold text-accent hover:underline">{c.jobNo}</Link>
                    {c.priority && c.priority !== "normal" && <Badge tone={c.priority === "express" ? "red" : "amber"}>{c.priority === "express" ? "Express" : "Urgent"}</Badge>}
                    {c.isWarranty && <Badge tone="blue">Warranty</Badge>}
                    {c.isInternal && <Badge tone="neutral">Refurbish</Badge>}
                    <span className="ml-auto text-[11.5px] text-ink-soft" title="In the shop for">{age(c.createdAt)}</span>
                  </div>
                  <div className="mt-0.5 font-medium">{deviceName(c)}</div>
                  <div className="text-[12px] text-ink-soft">{c.customer}{Number(c.total) > 0 ? ` · ${fmt(c.total, sym)}` : ""}</div>
                  {c.problems.length > 0 && <div className="mt-0.5 text-[12px]">{c.problems.join(", ")}</div>}
                  {c.promisedAt && <div className={`mt-0.5 text-[12px] ${c.overdue ? "font-semibold text-stop" : "text-ink-soft"}`}>Promised {when(c.promisedAt)}{c.overdue ? " · overdue" : ""}</div>}
                  <div className="mt-1.5 flex items-center gap-1">
                    {canAssign ? (
                      <select aria-label="Technician" value={c.technicianId ?? ""} onChange={(e) => assign(c.id, e.target.value)} className="h-7 min-w-0 flex-1 rounded border border-line bg-white px-1 text-[12px]">
                        <option value="">— nobody —</option>
                        {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                    ) : <span className="min-w-0 flex-1 truncate text-[12px] text-ink-soft">{c.technician ?? "Nobody yet"}</span>}
                    {canMove && ci > 0 && <button type="button" title={`Back to ${columns[ci - 1]!.label}`} className="h-7 rounded border border-line px-1.5 text-[12px] hover:bg-sel" onClick={() => move(c.id, columns[ci - 1]!.key)}>←</button>}
                    {canMove && ci < columns.length - 1 && <button type="button" title={`Move to ${columns[ci + 1]!.label}`} className="h-7 rounded border border-line px-1.5 text-[12px] hover:bg-sel" onClick={() => move(c.id, columns[ci + 1]!.key)}>→</button>}
                  </div>
                </article>
              ))}
              {!list.length && <p className="py-4 text-center text-[12px] text-ink-soft">—</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Live({ channel, onChange }: { channel: LiveChannel; onChange: () => void }) {
  useLiveUpdates(channel, onChange);
  return null;
}
