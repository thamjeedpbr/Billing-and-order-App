"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { openRegister, closeRegister } from "@/lib/services/register";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";

const NOTES = [500, 200, 100, 50, 20, 10, 5, 2, 1];
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"] as const;

function Keypad({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  const key = (k: string) => onChange(k === "⌫" ? value.slice(0, -1) : value === "0" ? k : (value + k).replace(/^0+(?=\d)/, ""));
  return (
    <div className="grid grid-cols-6 gap-1.5">
      {KEYS.map((k) => (
        <button key={k} type="button" onClick={() => key(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-12 rounded-xl border border-line bg-white text-[20px] font-semibold tabular-nums active:bg-brand-soft">{k}</button>
      ))}
    </div>
  );
}

/** Simple POS: open the cash register with the opening cash, in big type with a keypad. */
export function SimpleOpenRegister({ locationId, sym, onClose }: { locationId: number; sym: string; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [amount, setAmount] = useState("");
  const [pending, start] = useTransition();
  return (
    <Sheet title={t("Open the cash register")} onClose={onClose} width="w-[520px]" zIndex="z-[160]">
      <p className="mb-3 text-[16px] text-ink-soft">{t("Count the cash in the drawer before the first sale and type it here.")}</p>
      <div className="mb-3 flex items-center justify-between rounded-2xl bg-zebra px-5 py-4">
        <span className="text-[16px] font-semibold">{t("Cash in the drawer")}</span>
        <span className="text-[34px] font-black tabular-nums">{fmt(Number(amount || 0).toFixed(2), sym)}</span>
      </div>
      <Keypad value={amount} onChange={setAmount} />
      <button
        type="button"
        disabled={pending}
        onClick={() => start(async () => {
          const r = await openRegister({ locationId, openingAmount: Number(amount || 0) });
          if (!r.ok) return toast(r.error.message, "error");
          toast(t("Register opened"));
          onClose();
          router.refresh();
        })}
        className="mt-4 h-[72px] w-full rounded-2xl bg-accent text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40"
      >
        {pending ? t("Saving…") : t("✓ OPEN THE REGISTER")}
      </button>
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}

/** Simple POS: close the register by counting notes (+ / −) or typing the total; shows expected, counted and the difference. */
export function SimpleCloseRegister({ register, sym, onClose }: { register: { id: number; opening: string; cash: string; sales: number }; sym: string; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [den, setDen] = useState<Record<number, number>>({});
  const [manual, setManual] = useState<string | null>(null); // null = counting notes
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState(false);
  const expected = Number(register.opening) + Number(register.cash);
  const counted = manual != null ? Number(manual || 0) : NOTES.reduce((a, n) => a + n * (den[n] ?? 0), 0);
  const diff = Math.round((counted - expected) * 100) / 100;
  const bump = (n: number, d: number) => setDen((x) => ({ ...x, [n]: Math.max(0, (x[n] ?? 0) + d) }));

  return (
    <Sheet title={t("Close the cash register")} onClose={onClose} width="w-[600px]" zIndex="z-[160]">
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-zebra px-2 py-3"><div className="text-[13px] font-semibold uppercase text-ink-soft">{t("Should be")}</div><div className="text-[22px] font-black tabular-nums">{fmt(expected.toFixed(2), sym)}</div></div>
        <div className="rounded-2xl bg-zebra px-2 py-3"><div className="text-[13px] font-semibold uppercase text-ink-soft">{t("Counted")}</div><div className="text-[22px] font-black tabular-nums">{fmt(counted.toFixed(2), sym)}</div></div>
        <div className={`rounded-2xl px-2 py-3 ${Math.abs(diff) < 0.005 ? "bg-emerald-50 text-emerald-800" : diff < 0 ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}>
          <div className="text-[13px] font-semibold uppercase">{Math.abs(diff) < 0.005 ? t("Matches") : diff < 0 ? t("Short") : t("Extra")}</div>
          <div className="text-[22px] font-black tabular-nums">{fmt(Math.abs(diff).toFixed(2), sym)}</div>
        </div>
      </div>
      <p className="mb-2 text-[14px] text-ink-soft">{t("{n} bills on this register · opened with {opening}", { n: register.sales, opening: fmt(register.opening, sym) })}</p>

      {manual == null ? (
        <>
          <div className="grid grid-cols-3 gap-2">
            {NOTES.map((n) => (
              <div key={n} className="flex items-center justify-between rounded-xl border border-line bg-white px-2 py-1.5">
                <span className="w-14 text-[16px] font-bold tabular-nums">{sym}{n}</span>
                <button type="button" onClick={() => bump(n, -1)} aria-label={`${t("Less")} ${sym}${n}`} className="h-11 w-11 rounded-lg bg-zebra text-[22px] font-bold active:scale-95">−</button>
                <span className="w-8 text-center text-[18px] font-black tabular-nums">{den[n] ?? 0}</span>
                <button type="button" onClick={() => bump(n, 1)} aria-label={`${t("More")} ${sym}${n}`} className="h-11 w-11 rounded-lg bg-brand-soft text-[22px] font-bold text-brand-2 active:scale-95">+</button>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setManual("")} className="mt-2 h-11 w-full rounded-xl text-[15px] font-semibold text-ink-soft ring-1 ring-line active:bg-zebra">{t("…or type the counted total")}</button>
        </>
      ) : (
        <>
          <Keypad value={manual} onChange={setManual} />
          <button type="button" onClick={() => setManual(null)} className="mt-2 h-11 w-full rounded-xl text-[15px] font-semibold text-ink-soft ring-1 ring-line active:bg-zebra">{t("…or count the notes")}</button>
        </>
      )}

      {!confirm ? (
        <button type="button" disabled={pending || counted <= 0 && expected > 0} onClick={() => setConfirm(true)} className="mt-4 h-[72px] w-full rounded-2xl bg-red-600 text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
          {t("✕ CLOSE THE REGISTER")}
        </button>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-3">
          <button type="button" onClick={() => setConfirm(false)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98]">{t("✓ Keep it open")}</button>
          <button
            type="button"
            disabled={pending}
            onClick={() => start(async () => {
              const r = await closeRegister({ id: register.id, closingAmount: counted, note: null, denominations: manual != null ? null : Object.fromEntries(Object.entries(den).filter(([, v]) => v > 0)) });
              if (!r.ok) return toast(r.error.message, "error");
              toast(t("Register closed"));
              onClose();
              router.refresh();
            })}
            className="h-16 rounded-2xl bg-red-600 text-[18px] font-black text-white active:scale-[.98] disabled:opacity-40"
          >
            {pending ? t("Saving…") : t("✕ Yes, close it")}
          </button>
        </div>
      )}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}
