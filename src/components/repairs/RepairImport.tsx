"use client";
import { useState } from "react";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, LinkButton, PageHeader, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { PhoneText } from "@/components/phone/PhoneText";
import { CustomerPicker } from "@/components/sales/CustomerPicker";
import { BATCH_MAX } from "@/lib/repair-import-shape";
import type { CustomerOption } from "@/lib/services/sale-options";
import type { RepairSettings } from "@/lib/services/repair-settings";
import { importRepairsAction } from "@/app/(app)/repairs/actions";
import { RepairFileRows, RepairFileStep, useRepairFile, type CheckedLine } from "./RepairImportFile";

type Group = {
  key: string; lines: CheckedLine[]; /** as written in the file */ name: string; typed: string; mobile: string | null;
  customer: { id: number; name: string; mobile: string | null } | null; /** nobody to give the items to yet */ problem: string | null; otherNames: string[];
};

/**
 * Repairs › Import from Excel (modules/repair.md §Import from Excel): many customers in one file. Each customer is found
 * by mobile number, or added; another one can be picked for any of them. Jobs are made one customer at a time, so a
 * mistake in one leaves the others saved.
 */
export function RepairImport({ settings, sym, locations, defaultLocationId, canAddCustomer }: { settings: RepairSettings; sym: string; locations: Array<{ id: number; name: string }>; defaultLocationId: number | null; /** contact.customer.create */ canAddCustomer: boolean }) {
  const api = useRepairFile({ settings, customers: true });
  const [picks, setPicks] = useState<Record<string, CustomerOption>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<string | null>(null);
  const [locationId, setLocationId] = useState(String(defaultLocationId ?? ""));
  const [together, setTogether] = useState(true);
  const [waUpdates, setWaUpdates] = useState(true);
  const [saving, setSaving] = useState<{ done: number; of: number } | null>(null);
  const [saved, setSaved] = useState<Map<number, string>>(new Map());
  const [failed, setFailed] = useState<Record<string, string>>({});
  const reset = () => { setPicks({}); setNames({}); setPicking(null); setSaved(new Map()); setFailed({}); };
  // another file or another column: what was chosen for the old rows no longer fits
  const step = { ...api, open: (f: File | null) => { if (f) reset(); return api.open(f); }, setColumn: (...a: Parameters<typeof api.setColumn>) => { reset(); api.setColumn(...a); } };

  const groups: Group[] = [];
  if (api.ready) for (const l of api.lines) {
    const mobile = l.check?.mobile ?? null, typed = [l.customer.countryCode, l.customer.mobile].filter(Boolean).join(" ");
    const key = mobile ?? `?${typed}|${l.customer.name.toLowerCase()}`;
    let g = groups.find((x) => x.key === key);
    if (!g) {
      const picked = picks[key], customer = picked ? { id: picked.id, name: picked.name, mobile: picked.mobile } : l.check?.customer ?? null;
      groups.push(g = { key, lines: [], name: names[key] ?? l.customer.name, typed, mobile, customer, otherNames: [], problem: customer ? null : !mobile ? l.check?.mobileProblem ?? "Mobile number is missing" : !canAddCustomer ? "Not a customer yet, and you can't add customers. Pick one." : null });
    }
    if (l.customer.name && !g.name && names[key] == null) g.name = l.customer.name;
    else if (l.customer.name && l.customer.name.toLowerCase() !== g.name.toLowerCase() && names[key] == null && !g.otherNames.includes(l.customer.name)) g.otherNames.push(l.customer.name);
    g.lines.push(l);
  }
  for (const g of groups) if (!g.customer && !g.problem && !g.name.trim()) g.problem = "Customer name is missing. Type it, or pick a customer.";
  const todo = (g: Group) => (g.problem ? [] : g.lines.filter((l) => l.on && !saved.has(l.row)));
  // two numbers given to the same customer go in as one
  const send = new Map<string, { contactId: number | null; group: Group; keys: string[]; lines: CheckedLine[] }>();
  for (const g of groups) { const lines = todo(g); if (!lines.length) continue; const k = g.customer ? `c${g.customer.id}` : g.key; const at = send.get(k); if (at) { at.lines.push(...lines); at.keys.push(g.key); } else send.set(k, { contactId: g.customer?.id ?? null, group: g, keys: [g.key], lines: [...lines] }); }
  const jobs = [...send.values()].reduce((a, x) => a + x.lines.length, 0), fresh = [...send.values()].filter((x) => x.contactId == null).length;
  const stuck = groups.filter((g) => g.problem).length, blocked = api.lines.filter((l) => l.blocked.length).length;
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;

  const run = async () => {
    const parts = [...send.values()].flatMap((x) => Array.from({ length: Math.ceil(x.lines.length / BATCH_MAX) }, (_, i) => ({ ...x, lines: x.lines.slice(i * BATCH_MAX, (i + 1) * BATCH_MAX) })));
    setFailed({}); setPicking(null); let made = 0, bad = 0;
    for (const [i, p] of parts.entries()) {
      setSaving({ done: i, of: parts.length });
      const fail = (message: string) => { bad++; setFailed((f) => ({ ...f, ...Object.fromEntries(p.keys.map((k) => [k, message])) })); };
      try {
        const r = await importRepairsAction({ contactId: p.contactId, customer: p.contactId == null ? { name: p.group.name.trim(), mobile: p.group.mobile! } : null, locationId: Number(locationId) || null, together, waUpdates,
          devices: p.lines.map((l) => ({ ...l.item, estimate: l.item.estimate || null })) });
        if (r.ok) { made += r.data.ids.length; setSaved((s) => new Map([...s, ...p.lines.map((l, k) => [l.row, r.data.jobNos[k]!] as const)])); }
        else {
          const [at, why] = Object.entries(r.error.fieldErrors ?? {})[0] ?? [], row = p.lines[Number(/^devices\.(\d+)\./.exec(at ?? "")?.[1])]?.row;
          fail(`Not saved. ${row ? `Row ${row}: ` : ""}${(why?.[0] ?? r.error.message).replace(/^Item \d+: /, "")}`);
        }
      } catch {
        // no answer: these jobs may be there, so they are not sent again by themselves
        api.tick(p.lines.map((l) => l.row), false);
        fail("The connection was lost while saving. Look at the repairs list first: these jobs may be there already. If not, tick them again.");
      }
    }
    setSaving(null);
    toast(`${n(made, "job")} created${bad ? `, ${n(bad, "customer")} not saved` : ""}`, bad ? "error" : undefined);
  };

  return (
    <div>
      <PageHeader title="Import repairs" subtitle="Many customers and items from one Excel file" actions={<LinkButton href="/repairs" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <Card className="mb-3"><RepairFileStep api={step} customers disabled={!!saving} /></Card>
      {groups.length > 0 && <>
        <Card className="mb-3">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            {locations.length > 1 && <div className="max-sm:w-full"><Field label="Shop"><Select value={locationId} disabled={!!saving} onChange={(e) => setLocationId(e.target.value)} className="!w-52 max-sm:!w-full">{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field></div>}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5 max-sm:w-full max-sm:flex-none max-sm:gap-3">
              <Checkbox label="Keep a customer's items together as one repair (one job card)" checked={together} disabled={!!saving} onChange={(e) => setTogether(e.target.checked)} />
              <Checkbox label="Send updates on WhatsApp" checked={waUpdates} disabled={!!saving} onChange={(e) => setWaUpdates(e.target.checked)} />
            </div>
            <div className="flex flex-col items-end gap-1 max-sm:w-full max-sm:items-stretch">
              {saved.size > 0 && !jobs && !saving ? <LinkButton href="/repairs" variant="primary">Go to repairs</LinkButton>
                : <Button type="button" disabled={!!saving || !jobs} onClick={() => void run()}>{saving ? `Saving ${saving.done + 1} of ${saving.of}…` : jobs ? `Create ${n(jobs, "job")} for ${n(send.size, "customer")}` : "Nothing to create"}</Button>}
            </div>
          </div>
          <p className="mt-2 text-[12.5px] text-ink-soft" role="status">{[saved.size ? `${n(saved.size, "job")} created` : "", fresh ? `${n(fresh, "new customer")} will be added` : "", stuck ? `${n(stuck, "customer")} to fix` : "", blocked ? `${n(blocked, "row")} with a problem` : ""].filter(Boolean).join(" · ") || "Every customer was found and every row is fine."}</p>
        </Card>
        <div className="flex flex-col gap-3">
          {groups.map((g) => { const c = g.customer, done = g.lines.every((l) => saved.has(l.row)), started = g.lines.some((l) => saved.has(l.row)); return (
            <section key={g.key} className={`rounded-[10px] border bg-white ${g.problem ? "border-red-300" : "border-line"}`}>
              <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-soft px-3 py-2.5">
                <div className="min-w-0 flex-1 text-[14px]">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><b className="font-semibold">{c?.name ?? (g.name || "No name")}</b>
                    <span className="text-[13px] text-ink-soft">{c ? <PhoneText value={c.mobile} /> : g.mobile ? <PhoneText value={g.mobile} /> : g.typed}</span>
                    {done ? <Badge tone="blue">Saved</Badge> : c ? <Badge>{picks[g.key] ? "Picked by you" : "Customer"}</Badge> : <Badge tone={g.problem ? "red" : "blue"}>{g.problem ? "To fix" : "New customer"}</Badge>}
                    <span className="text-[13px] text-ink-soft">{n(g.lines.length, "item")}</span></span>
                  {c && g.name && c.name.toLowerCase() !== g.name.toLowerCase() && <span className="block text-[12.5px] text-ink-soft">In the file: {[g.name, picks[g.key] ? g.typed : ""].filter(Boolean).join(", ")}</span>}
                  {g.otherNames.length > 0 && <span className="block text-[12.5px] text-accent-2">The same number is also written for {g.otherNames.join(", ")}</span>}
                  {g.problem && <span className="block text-[12.5px] text-red-700">{g.problem}</span>}
                </div>
                {!c && g.mobile && canAddCustomer && !g.lines.some((l) => l.customer.name) && <Input aria-label="Customer name" placeholder="Customer name" value={names[g.key] ?? ""} disabled={!!saving} onChange={(e) => setNames((x) => ({ ...x, [g.key]: e.target.value }))} className="!w-48" />}
                {!started && !saving && (picks[g.key]
                  ? <Button type="button" variant="ghost" onClick={() => { setPicks((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== g.key))); setPicking(null); }}>Undo pick</Button>
                  : <Button type="button" variant="secondary" aria-expanded={picking === g.key} onClick={() => setPicking(picking === g.key ? null : g.key)}>{c ? "Change customer" : "Pick a customer"}</Button>)}
              </header>
              {picking === g.key && !saving && <div className="border-b border-line-soft bg-brand-soft p-3"><div className="max-w-md rounded-[10px] border border-line bg-white p-2.5">
                <CustomerPicker autoOpen searchKind="repair" customers={[]} value="" sym={sym} onAdded={() => {}} onChange={(_id, x) => { if (x) { setPicks((p) => ({ ...p, [g.key]: x })); setPicking(null); } }} /></div></div>}
              {failed[g.key] && <div className="p-3 pb-0"><Alert>{failed[g.key]}</Alert></div>}
              <RepairFileRows api={api} lines={g.lines} sym={sym} disabled={!!saving} saved={saved} />
            </section>); })}
        </div>
      </>}
    </div>
  );
}
