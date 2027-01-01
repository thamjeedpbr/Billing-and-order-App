"use client";
import { useState } from "react";
import { useT } from "@/lib/i18n";

/** The steps of a sale, one card each (docs/22 §4.5 "Guided first use"). Big picture, two lines, Next. */
const STEPS: Array<{ icon: string; title: string; text: string }> = [
  { icon: "👆", title: "Tap a product", text: "The products are on the left. One tap adds one. A product with kinds asks which one." },
  { icon: "🛒", title: "It goes into the cart", text: "The cart is on the right. Tap a line to change how much. Tap ✕ to remove it — Undo brings it back." },
  { icon: "💵", title: "Tap the big blue button", text: "PAY shows the total. For kitchen items the button says SEND TO KITCHEN instead." },
  { icon: "🧾", title: "Tap the note the customer gave", text: "₹100, ₹200, ₹500… The change to give back appears in big letters. Then tap DONE." },
  { icon: "✅", title: "Give the change, next customer", text: "The next screen shows the change and the token. ORDERS at the bottom shows the orders and what to do next." },
];
const REGISTER = { icon: "🔓", title: "Open the cash register first", text: "Use the balance of Cash in hand, or type the cash in the drawer. Close it at the end to get the report." };
const ORDERS = [
  { icon: "📝", title: "ORDER now, pay later", text: "ORDER gives the customer a token without taking money. The order waits in ORDERS." },
  { icon: "🚦", title: "The colour shows what to do", text: "Orange: being prepared. Red: ready, not paid. Green: ready and paid, so tap COMPLETED when the customer has it." },
];

/** `orders` / `register`: the shop uses the ORDER button / opens the register before billing (Settings › POS settings). */
export function SimpleGuide({ onClose, onPractice, orders = false, register = false }: { onClose: () => void; onPractice: () => void; orders?: boolean; register?: boolean }) {
  const t = useT();
  const [i, setI] = useState(0);
  const steps = [...(register ? [REGISTER] : []), ...STEPS, ...(orders ? ORDERS : [])];
  const s = steps[i]!;
  const last = i === steps.length - 1;
  return (
    <div className="fixed inset-0 z-[220] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-xl rounded-3xl bg-white p-6 text-center shadow-2xl">
        <div className="mb-2 text-[15px] font-semibold uppercase tracking-wide text-ink-soft">{t("Step {n} of {total}", { n: i + 1, total: steps.length })}</div>
        <div className="text-[96px] leading-none">{s.icon}</div>
        <h2 className="mt-3 text-[28px] font-black leading-tight">{t(s.title)}</h2>
        <p className="mx-auto mt-2 max-w-md text-[18px] text-ink-soft">{t(s.text)}</p>
        <div className="mt-5 flex justify-center gap-2">
          {steps.map((_, k) => <span key={k} className={`h-2.5 w-2.5 rounded-full ${k === i ? "bg-brand" : "bg-line"}`} />)}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          {i > 0 ? (
            <button type="button" onClick={() => setI(i - 1)} className="h-16 rounded-2xl bg-white text-[18px] font-bold text-ink ring-1 ring-line active:scale-[.98]">{t("← Back")}</button>
          ) : (
            <button type="button" onClick={onClose} className="h-16 rounded-2xl bg-white text-[18px] font-bold text-ink-soft ring-1 ring-line active:scale-[.98]">{t("Skip")}</button>
          )}
          {last ? (
            <button type="button" onClick={onClose} className="h-16 rounded-2xl bg-accent text-[20px] font-black text-white active:scale-[.98]">{t("✓ Got it")}</button>
          ) : (
            <button type="button" onClick={() => setI(i + 1)} className="h-16 rounded-2xl bg-brand text-[20px] font-black text-white active:scale-[.98]">{t("Next →")}</button>
          )}
        </div>
        {last && (
          <button type="button" onClick={onPractice} className="mt-3 h-14 w-full rounded-2xl bg-brand-soft text-[17px] font-bold text-accent-2 ring-1 ring-[#c9d9f8] active:scale-[.98]">
            {t("🎓 Try it first — practice mode, nothing is saved")}
          </button>
        )}
      </div>
    </div>
  );
}
