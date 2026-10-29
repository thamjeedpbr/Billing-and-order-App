"use client";
import { useEffect, useState } from "react";
import { searchCustomersAction, quickAddCustomerAction } from "@/lib/services/sales";
import { Badge, Button, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { Sheet } from "./Sheet";
import type { Customer } from "./types";

export function CustomerSheet({
  current,
  onClose,
  onPick,
  sym,
  title = "Customer",
  promptMessage,
  zIndex = "z-[200]",
}: {
  current: Customer | null;
  onClose: () => void;
  onPick: (c: Customer | null) => void;
  sym: string;
  title?: string;
  promptMessage?: string;
  zIndex?: string;
}) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Customer[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  useEffect(() => {
    let on = true;
    const t = setTimeout(async () => {
      const r = await searchCustomersAction(q);
      if (on) setRows(r);
    }, q ? 150 : 0);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <Sheet title={title} onClose={onClose} zIndex={zIndex}>
      {promptMessage && (
        <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-[12.5px] text-amber-900 font-medium">
          {promptMessage}
        </div>
      )}
      <Input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search mobile number or name…"
        inputMode="tel"
        className="!h-10 mb-2 !text-[14px]"
        onKeyDown={(e) => {
          if (e.key === "Enter" && rows[0]) onPick(rows[0]);
        }}
      />
      <ul className="max-h-64 divide-y divide-line-soft overflow-auto rounded-md border border-line">
        {rows.map((c) => (
          <li key={c.id}>
            <button
              onClick={() => onPick(c)}
              className={`flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-brand-soft ${current?.id === c.id ? "bg-brand-soft" : ""}`}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-zebra text-[12px] font-bold">{c.name[0]}</span>
              <span className="flex-1">
                <span className="block text-[13px] font-medium">
                  {c.name}
                  {c.isDefault && <Badge tone="blue">walk-in</Badge>}
                </span>
                <span className="block text-[11px] text-ink-soft">
                  {c.mobile}
                  {c.code ? ` · ${c.code}` : ""}
                </span>
              </span>
              {Number(c.due) > 0.005 && <span className="text-[12px] tabular-nums text-amber-700">due {fmt(c.due, sym)}</span>}
              {Number(c.due) < -0.005 && <span className="text-[12px] tabular-nums text-emerald-700">advance {fmt(Math.abs(Number(c.due)), sym)}</span>}
            </button>
          </li>
        ))}
        {rows.length === 0 && (
          <li className="px-3 py-3 text-[12.5px] text-ink-soft">
            {q.trim() ? "No matching customer found. Add them with just name & mobile below." : "No customers yet."}
          </li>
        )}
      </ul>
      {!adding ? (
        <div className="mt-3 flex items-center justify-between border-t border-line-soft pt-2.5">
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              if (/^\d{6,}$/.test(q.trim())) {
                setMobile(q.trim());
                setName("");
              } else {
                setName(q.trim());
                setMobile("");
              }
            }}
            className="text-[13px] font-semibold text-brand hover:underline"
          >
            + New customer {q.trim() ? `"${q.trim()}"` : ""}
          </button>
          <span className="text-[11px] text-ink-soft">Just name &amp; mobile</span>
        </div>
      ) : (
        <form
          className="mt-3 rounded-md border border-line bg-zebra p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const trimmedMobile = mobile.trim();
            const trimmedName = name.trim();
            if (trimmedMobile.length < 6) {
              return toast("Mobile number must be at least 6 digits", "error");
            }
            if (!trimmedName) {
              return toast("Customer name is required", "error");
            }
            const r = await quickAddCustomerAction({ name: trimmedName, mobile: trimmedMobile });
            if (!r.ok) {
              const msg = r.error.fieldErrors
                ? Object.values(r.error.fieldErrors).flat().join(", ")
                : r.error.message;
              return toast(msg || "Could not add customer", "error");
            }
            const found = await searchCustomersAction(trimmedMobile);
            const c = found.find((x) => x.id === r.data.id) ?? {
              id: r.data.id,
              name: trimmedName,
              mobile: trimmedMobile,
              code: null,
              isDefault: false,
              priceGroupId: null,
              customerGroupId: null,
              creditLimit: null,
              groupPriceGroupId: null,
              groupDiscount: null,
              due: "0",
            };
            onPick(c);
            toast(`Customer "${trimmedName}" created and selected`);
          }}
        >
          <div className="mb-2 text-xs font-semibold text-ink">Add New Customer (Name &amp; Mobile)</div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11.5px] text-ink-soft">
              Name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name" required autoFocus />
            </label>
            <label className="text-[11.5px] text-ink-soft">
              Mobile
              <Input value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="Mobile no." inputMode="tel" required />
            </label>
          </div>
          <div className="mt-2.5 flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" className="!h-8 !text-xs" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" className="!h-8 !text-xs font-semibold">
              Add Customer
            </Button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

