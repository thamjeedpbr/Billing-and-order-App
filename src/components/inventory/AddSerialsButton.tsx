"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Field, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { addSerialsToStock, untrackedOnHandAction } from "@/lib/services/serial-actions";
import { duplicateSerials, parseSerialList } from "@/lib/serials";

type Res = { ok: true; data: { added: number } } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } };

/**
 * "Add serials" (product page › Serials): paste the IMEIs of units already on hand that have none — stock bought before
 * serials were switched on, or received without them. Capped at the untracked qty at that shop; quantity never changes.
 */
export function AddSerialsButton({ variations, locations, defaultLocationId }: { variations: Array<{ id: number; name: string }>; locations: Array<{ id: number; name: string }>; defaultLocationId: number | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [variationId, setVariationId] = useState<number>(variations[0]?.id ?? 0);
  const [locationId, setLocationId] = useState<number>(defaultLocationId ?? locations[0]?.id ?? 0);
  const [text, setText] = useState("");
  const [cap, setCap] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!open || !variationId || !locationId) return;
    let live = true;
    untrackedOnHandAction(variationId, locationId).then((n) => { if (live) setCap(n); }).catch(() => { if (live) setCap(null); });
    return () => { live = false; };
  }, [open, variationId, locationId]);
  const list = parseSerialList(text);
  const dup = duplicateSerials(list);
  const over = cap != null && list.length > cap;
  if (!variations.length || !locations.length) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => { setOpen(true); setMsg(null); }}>Add serials to stock</Button>
      {open && (
        <Modal title="Add serials to stock on hand" onClose={() => setOpen(false)}>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); start(async () => {
            setMsg(null);
            const r = await addSerialsToStock({ variationId, locationId, serials: text }) as Res;
            if (!r.ok) { setMsg(r.error.message); return; }
            toast(`${r.data.added} serial${r.data.added === 1 ? "" : "s"} added`); setOpen(false); setText(""); router.refresh();
          }); }}>
            {msg && <Alert>{msg}</Alert>}
            <div className="grid grid-cols-2 gap-2">
              {variations.length > 1 && <Field label="Variant"><Select value={variationId} onChange={(e) => setVariationId(Number(e.target.value))}>{variations.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</Select></Field>}
              <Field label="Shop"><Select value={locationId} onChange={(e) => setLocationId(Number(e.target.value))}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            </div>
            <Field label="Serial numbers / IMEIs" hint="One per line or comma-separated — scan them one after another">
              <Textarea autoFocus rows={6} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-[12.5px]" />
            </Field>
            <p className={`text-[12.5px] ${over || dup.length ? "text-[#C62828]" : "text-ink-soft"}`}>
              {list.length} entered · {cap == null ? "…" : `${cap} unit${cap === 1 ? "" : "s"} on hand without a serial`}{dup.length ? ` · ${dup[0]} entered twice` : ""}
            </p>
            <p className="text-[12px] text-ink-soft">Stock quantity does not change; each unit just gets its number.</p>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" disabled={pending || !list.length || over || dup.length > 0}>{pending ? "Saving…" : `Add ${list.length || ""}`}</Button></div>
          </form>
        </Modal>
      )}
    </>
  );
}
