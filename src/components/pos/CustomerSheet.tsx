"use client";
import { useEffect, useState } from "react";
import { PointsTag } from "@/components/loyalty/PointsTag";
import { searchCustomersAction, quickAddCustomerAction } from "@/lib/services/sales";
import { Badge, Button, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { Sheet } from "./Sheet";
import { PhoneInput } from "@/components/phone/PhoneInput";
import type { Customer } from "./types";
import { PhoneText } from "@/components/phone/PhoneText";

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
        <div className="mb-3 rounded-lg border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[14px] font-medium text-accent-2">
          {promptMessage}
        </div>
      )}
      <Input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Phone number or name"
        inputMode="tel"
        className="mb-2 !text-[15px]"
        onKeyDown={(e) => {
          if (e.key === "Enter" && rows[0]) onPick(rows[0]);
        }}
      />
      <ul className="max-h-64 divide-y divide-line-soft overflow-auto rounded-lg border border-line">
        {rows.map((c) => (
          <li key={c.id}>
            <button
              onClick={() => onPick(c)}
              className={`flex min-h-[44px] w-full items-center gap-3 px-3 py-1.5 text-left hover:bg-zebra ${current?.id === c.id ? "bg-brand-soft" : ""}`}
            >
              <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full border border-line-soft bg-zebra text-[12.5px] font-semibold text-brand">{c.name[0]}</span>
              <span className="flex-1">
                <span className="block text-[14px] font-semibold">
                  {c.name}
                  {c.isDefault && <Badge tone="blue">walk-in</Badge>}
                </span>
                <span className="block text-[13px] text-ink-soft">
                  <PhoneText value={c.mobile} />
                  {c.code ? ` · ${c.code}` : ""}
                </span>
              </span>
              {Number(c.due) > 0.005 && <span className="text-[13px] font-semibold tabular-nums text-accent-2">owes {fmt(c.due, sym)}</span>}
              {Number(c.due) < -0.005 && <span className="text-[13px] tabular-nums text-ink-soft">advance {fmt(Math.abs(Number(c.due)), sym)}</span>}
              {c.points != null && Number(c.points) !== 0 && <span className="text-[12.5px] tabular-nums text-accent"><PointsTag points={c.points} min={c.pointsMin} bare /></span>}
            </button>
          </li>
        ))}
        {rows.length === 0 && (
          <li className="px-3 py-3 text-[14px] text-ink-soft">
            {q.trim() ? "No customer matches. Add one below with just a name and phone number." : "No customers yet."}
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
            className="text-[14px] font-semibold text-accent hover:underline"
          >
            + New customer {q.trim() ? `"${q.trim()}"` : ""}
          </button>
          <span className="text-[13px] text-ink-soft">Just a name and phone number</span>
        </div>
      ) : (
        <form
          className="mt-3 rounded-lg border border-line bg-zebra p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const trimmedMobile = mobile.trim();
            const trimmedName = name.trim();
            if (!trimmedMobile) return toast("Enter the phone number", "error");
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
              points: null,
              pointsMin: null,
            };
            onPick(c);
            toast(`Customer "${trimmedName}" created and selected`);
          }}
        >
          <div className="mb-2 text-[14px] font-semibold text-ink">New customer</div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[13.5px] font-medium text-ink-soft">
              Name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name" required autoFocus />
            </label>
            <label className="text-[13.5px] font-medium text-ink-soft">
              Phone
              <PhoneInput onPhoneChange={setMobile} required />
            </label>
          </div>
          <div className="mt-2.5 flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="money">
              Add customer
            </Button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

