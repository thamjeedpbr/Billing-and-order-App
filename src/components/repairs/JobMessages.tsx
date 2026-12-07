"use client";
import { useState } from "react";
import type { RepairJobView } from "@/lib/services/repair";
import { REPAIR_MESSAGE_EVENTS, REPAIR_MESSAGE_LABEL, renderRepairMessage, type RepairMessageEvent } from "@/lib/services/repair-settings";
import { logMessageAction } from "@/app/(app)/repairs/actions";
import { Button, Field, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fmt } from "@/components/documents/money";
import { deviceName } from "./status";
import { useBusinessCountry } from "@/components/phone/CountryContext";
import { firstNumber, openWhatsApp, RecipientField } from "@/components/phone/WhatsAppSend";
import { displayTimeZone } from "@/lib/format";

export type MessageCtx = { templates: Record<RepairMessageEvent, string>; labels: Record<string, string>; shop: string; shopPhone: string; sym: string; batchDevices?: string[];
  /** where customer links point (lib/public-origin.ts); null = this address */
  origin?: string | null;
  /** prompts the WhatsApp auto-messages already send (Settings › Messaging): not offered after the action */
  auto?: string[] };

const dateText = (v: string | Date | null) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }) : "");

/** The customer's WhatsApp number, or "" for a placeholder mobile ("-", zeros). */
export const customerMobile = (v: RepairJobView) => (v.customer?.mobile && !/^[-0\s]*$/.test(v.customer.mobile) ? v.customer.mobile : "");

/** Fill the template for this job (the tracking link is this page's own origin — the server can't know the public host). */
export function jobMessage(v: RepairJobView, ctx: MessageCtx, event: RepairMessageEvent) {
  const { job, money } = v;
  const device = ctx.batchDevices && ctx.batchDevices.length > 1 && event === "received" ? ctx.batchDevices.join(", ") : deviceName(job);
  return renderRepairMessage(ctx.templates[event], {
    customer: v.customer?.name ?? "", job_no: job.jobNo, device, status: (ctx.labels[job.status] ?? job.status).toLowerCase(),
    total: fmt(money.total, ctx.sym), due: fmt(money.due, ctx.sym), estimate: money.estimate != null ? fmt(money.estimate, ctx.sym) : "",
    promised: dateText(job.promisedAt), track_link: `${ctx.origin ?? window.location.origin}/t/${job.publicToken}`, shop: ctx.shop, shop_phone: ctx.shopPhone,
    warranty: job.warrantyUntil ?? "", warranty_until: job.warrantyUntil ?? "", warranty_note: job.warrantyNote ?? "", hasDue: Number(money.due) > 0.005,
  });
}

/** Pick the message, check / edit the text, open WhatsApp (click-to-chat) and note it on the timeline. */
export function MessageModal({ v, ctx, initial, onClose }: { v: RepairJobView; ctx: MessageCtx; initial: RepairMessageEvent; onClose: () => void }) {
  const [event, setEvent] = useState<RepairMessageEvent>(initial);
  const [text, setText] = useState(() => jobMessage(v, ctx, initial));
  const to = [{ label: "Mobile", value: customerMobile(v) }, { label: "Alternate", value: v.customer?.altMobile }];
  const [phone, setPhone] = useState(() => firstNumber(to));
  const country = useBusinessCountry();
  const send = () => {
    openWhatsApp(phone, country, text);
    void logMessageAction({ jobId: v.job.id, event });
    onClose();
  };
  return (
    <Modal title="Message the customer" onClose={onClose} width="w-[560px]">
      <div className="flex flex-col gap-3">
        <Field label="Message">
          <Select value={event} onChange={(e) => { const ev = e.target.value as RepairMessageEvent; setEvent(ev); setText(jobMessage(v, ctx, ev)); }}>
            {REPAIR_MESSAGE_EVENTS.map((e) => <option key={e} value={e}>{REPAIR_MESSAGE_LABEL[e]}</option>)}
          </Select>
        </Field>
        <RecipientField to={to} value={phone} onChange={setPhone} label={`To ${v.customer?.name ?? "the customer"}`} />
        <Field label="Text"><Textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <p className="text-[12px] text-ink-soft">The wording comes from Settings › Repair › Messages.</p>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Back</Button><Button onClick={send} disabled={!text.trim()}>Open WhatsApp</Button></div>
      </div>
    </Modal>
  );
}
