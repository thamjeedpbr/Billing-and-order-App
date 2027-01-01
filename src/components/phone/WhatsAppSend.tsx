"use client";
import { useState, type ReactNode } from "react";
import { Button, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { digitsOnly, showPhone, waLink, waNumber } from "@/lib/phone-core";
import { useBusinessCountry } from "./CountryContext";
import { PhoneInput } from "./PhoneInput";
import { plainSigns } from "@/lib/currency-signs";

/**
 * Sending a message to a customer / supplier over WhatsApp (docs/06 §17 "Sending"), the same everywhere — invoices,
 * statements, payment reminders, rentals, repairs. Like Quikpair's share sheet:
 *  - the saved numbers (mobile, alternate…) are offered as choices, plus "Other number";
 *  - the chosen number stays editable (with its country code) and is used for this message only — never saved;
 *  - the message is editable; WhatsApp (click-to-chat) or SMS opens with it, nothing is sent by the server.
 */
export type SendTo = { label: string; value: string | null | undefined };

/** A saved number worth offering: not empty and not a placeholder ("-", zeros). */
const usable = (v: string | null | undefined): v is string => !!v && !/^[-0\s+]*$/.test(v);

/** The choices: each usable saved number once (compared by digits), in the order given. */
export function sendChoices(to: SendTo[]): Array<{ label: string; value: string }> {
  const seen = new Set<string>(); const out: Array<{ label: string; value: string }> = [];
  for (const t of to) {
    if (!usable(t.value)) continue;
    const k = digitsOnly(t.value).replace(/^0+/, "");
    if (seen.has(k)) continue;
    seen.add(k); out.push({ label: t.label, value: t.value });
  }
  return out;
}

/** The number to send to: a saved one picked as a chip, or typed. Shows the chips only when there is a saved number. */
export function RecipientField({ to, value, onChange, label = "Send to" }: { to: SendTo[]; value: string; onChange: (v: string) => void; label?: string }) {
  const country = useBusinessCountry();
  const choices = sendChoices(to);
  const [pick, setPick] = useState<number>(() => choices.findIndex((c) => c.value === value)); // -1 = other number
  const [round, setRound] = useState(0); // remounts the field when a chip puts another number in it
  const choose = (i: number) => { setPick(i); setRound((r) => r + 1); onChange(i >= 0 ? choices[i]!.value : ""); };
  const chip = (on: boolean) => `rounded-full border px-2.5 py-1 text-[12px] ${on ? "border-brand bg-brand/10 font-semibold text-brand" : "border-line text-ink-soft hover:border-brand"}`;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-ink-soft">{label}</span>
      {choices.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Saved numbers">
          {choices.map((c, i) => (
            <button key={c.value} type="button" role="radio" aria-checked={pick === i} onClick={() => choose(i)} className={chip(pick === i)}>
              {c.label} · <span className="tabular-nums">{showPhone(c.value, country)}</span>
            </button>
          ))}
          <button type="button" role="radio" aria-checked={pick === -1} onClick={() => choose(-1)} className={chip(pick === -1)}>Other number</button>
        </div>
      )}
      <PhoneInput key={round} defaultValue={value} onPhoneChange={onChange} autoFocus={pick === -1 && round > 0}
        placeholder={choices.length ? "Number for this message" : "Mobile — or leave empty to pick in WhatsApp"} className="tabular-nums" />
      <span className="text-[11.5px] text-ink-soft">Change the number if needed — it is used for this message only, not saved.</span>
    </div>
  );
}

/** First usable saved number, or "" — the starting recipient. */
export const firstNumber = (to: SendTo[]) => sendChoices(to)[0]?.value ?? "";

/** Open WhatsApp click-to-chat (no number: WhatsApp asks who to send it to). */
export function openWhatsApp(phone: string, country: Parameters<typeof waLink>[1], text: string) {
  window.open(waLink(phone, country, text), "_blank", "noopener");
}

/**
 * The send dialog. `message` is the starting text (editable). `children` go under the message (a link row, a PDF button…).
 * `onSent` runs after WhatsApp / SMS opens (e.g. to note it on a timeline).
 */
export function WhatsAppSendModal({ title, to, message, onClose, onSent, optOut, children, width }: {
  title: string; to: SendTo[]; message: string; onClose: () => void; onSent?: (via: "whatsapp" | "sms") => void;
  /** the contact asked not to get WhatsApp messages: say so (the cashier may still send one they asked for) */
  optOut?: boolean; children?: ReactNode; width?: string;
}) {
  const country = useBusinessCountry();
  const [phone, setPhone] = useState(() => firstNumber(to));
  const [text, setText] = useState(message);
  const digits = waNumber(phone, country);
  const send = (via: "whatsapp" | "sms") => {
    if (via === "whatsapp") openWhatsApp(phone, country, text);
    else window.location.href = `sms:${digits ? `+${digits}` : ""}?&body=${encodeURIComponent(plainSigns(text))}`;
    onSent?.(via); onClose();
  };
  const copy = async () => { await navigator.clipboard.writeText(plainSigns(text)); toast("Message copied"); };
  return (
    <Modal title={title} onClose={onClose} width={width ?? "w-[520px]"}>
      <div className="flex flex-col gap-3">
        {optOut && <p className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-900">This contact opted out of WhatsApp messages — send only if they asked for this one.</p>}
        <RecipientField to={to} value={phone} onChange={setPhone} />
        <label className="text-[12px] font-medium text-ink-soft">Message
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} className="mt-1 text-[13px]" />
        </label>
        {children}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="button" variant="secondary" onClick={() => void copy()} disabled={!text.trim()}>Copy</Button>
          <Button type="button" variant="secondary" onClick={() => send("sms")} disabled={!text.trim() || !digits}>SMS</Button>
          <Button type="button" onClick={() => send("whatsapp")} disabled={!text.trim()} className="!bg-[#25d366] !text-white hover:!brightness-95">WhatsApp</Button>
        </div>
      </div>
    </Modal>
  );
}
