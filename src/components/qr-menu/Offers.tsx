"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { useConfirm } from "@/components/ui/useConfirm";
import { fieldError, Note, Thumb, useRun } from "@/components/store/StoreUI";
import { useTimeZone } from "@/components/phone/CountryContext";
import { shrinkImage } from "@/components/used-devices/shrink";
import { fmtDateTime } from "@/lib/format";
import { cancelOfferAction, countAudienceAction, newOfferAction } from "@/app/(app)/qr-menu/actions";
import { audienceSchema, audienceWords, OFFER_LIMITS, OFFER_STATUS, type Audience } from "@/lib/qr-menu/offers";
import type { offersPage } from "@/lib/services/list-actions";
import type { ActionResult } from "@/lib/validation/common";
import { PickFile } from "./ArrangeModals";

type Row = Awaited<ReturnType<typeof offersPage>>["rows"][number];
const guests = (n: number) => `${n} ${n === 1 ? "guest" : "guests"}`;

export function OffersTable({ initial, loadMore, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; empty: React.ReactNode }) {
  const tz = useTimeZone(), { run, busy } = useRun(), { ask, confirmDialog } = useConfirm(), router = useRouter();
  // the counts of one going out now, for as long as it does
  const going = initial.rows.some((o) => o.going);
  useEffect(() => { if (!going) return; const t = setInterval(() => router.refresh(), 4000); return () => clearInterval(t); }, [going, router]);
  const cancel = async (o: Row) => { if (await ask({ title: `Don't send "${o.title}"?`, message: "It is taken off the plan. Guests don't hear of it.", confirmLabel: "Don't send" })) await run(() => cancelOfferAction({ id: o.id }), "Offer cancelled"); };
  const cols: Col<Row>[] = [
    { key: "offer", label: "Offer", mobile: "title", render: (o) => <span className="flex items-center gap-2.5">{o.image && <Thumb url={o.image} size={36} />}<span className="min-w-0"><span className="block font-medium">{o.title}</span><span className="block text-[12.5px] text-ink-soft">{o.body}</span></span></span> },
    { key: "when", label: "Time", mobile: "sub", className: "whitespace-nowrap tabular-nums", render: (o) => fmtDateTime(o.sendAt, tz) },
    { key: "to", label: "To", mobile: "sub", render: (o) => audienceWords(o.audience) },
    { key: "status", label: "Status", mobile: "badge", render: (o) => <Badge tone={o.status === "sent" ? "blue" : "neutral"}>{OFFER_STATUS[o.status]}</Badge> },
    { key: "sent", label: "Sent", align: "right", mobile: "value", render: (o) => o.sent },
    { key: "opened", label: "Opened", align: "right", mobile: "hide", render: (o) => o.opened },
    { key: "not", label: "Not sent", align: "right", mobile: "hide", render: (o) => (o.failed + o.held ? <span title={[o.failed && `${o.failed} couldn't be reached`, o.held && `${o.held} already had an offer that day`].filter(Boolean).join(", ")}>{o.failed + o.held}</span> : 0) },
    { key: "act", label: "", mobile: "actions", render: (o) => (o.status === "waiting" ? <Button type="button" variant="ghost" disabled={busy} onClick={() => void cancel(o)}>Cancel</Button> : null) },
  ];
  return <>{confirmDialog}<InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(o) => o.id} empty={empty} /></>;
}

export function OfferForm({ shop, closeHref }: { shop: string; closeHref: string }) {
  const router = useRouter(), { run, busy } = useRun(), { ask, confirmDialog } = useConfirm();
  const [f, setF] = useState({ title: "", body: "", who: "all" as Audience["who"], days: "30", later: false, at: "" });
  const [file, setFile] = useState<{ file: File; url: string } | null>(null);
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const up = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setRes(null); };
  const audience = audienceSchema.safeParse({ who: f.who, days: f.who === "all" ? 1 : f.days });
  const key = audience.success ? JSON.stringify(audience.data) : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    const t = setTimeout(async () => { const r = await countAudienceAction(JSON.parse(key) as Audience); if (live) setCount(r.ok ? r.data.guests : null); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [key]);
  const url = useRef<string | null>(null);
  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);
  const pick = async (x: File | null) => { if (url.current) URL.revokeObjectURL(url.current); url.current = null; if (!x) return setFile(null); const small = await shrinkImage(x); url.current = URL.createObjectURL(small); setFile({ file: small, url: url.current }); };
  const ready = !!f.title.trim() && !!f.body.trim() && !!key && (f.later ? !!f.at : !!count);
  const send = async () => {
    if (!ready || busy || !audience.success) return;
    if (!f.later && !(await ask({ title: `Send to ${guests(count!)} now?`, message: "It can't be taken back once it is sent.", confirmLabel: "Send now" }))) return;
    const r = await run(() => newOfferAction({ title: f.title, body: f.body, audience: audience.data, sendAt: f.later ? f.at : null, file: file?.file ?? null }), (d) => (d.now ? "Sending" : "The offer will be sent at its time"));
    setRes(r);
    if (r.ok) router.push(closeHref, { scroll: false });
  };
  // the question stays outside the form: it is a form of its own, and one inside another never sends
  return (
    <>{confirmDialog}<form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <Field label="Title" error={fieldError(res, "title")}><Input autoFocus value={f.title} maxLength={OFFER_LIMITS.title} placeholder="Example: Biryani Friday" onChange={(e) => up({ title: e.target.value })} /></Field>
      <Field label="Message" error={fieldError(res, "body")}><Textarea rows={3} value={f.body} maxLength={OFFER_LIMITS.body} placeholder="Example: 20% off all biryani today, 12 to 4" onChange={(e) => up({ body: e.target.value })} /></Field>
      <Field label="Picture (optional)" error={fieldError(res, "file")}><div className="flex items-center gap-2">{file && <Thumb url={file.url} size={56} />}<PickFile label={file ? "Change picture" : "Add picture"} disabled={busy} onFile={(x) => void pick(x)} />{file && <Button type="button" variant="ghost" onClick={() => void pick(null)}>Remove</Button>}</div></Field>
      <Field label="Send to" error={fieldError(res, "audience")}>
        <Select value={f.who} onChange={(e) => up({ who: e.target.value as Audience["who"] })}><option value="all">Everyone who agreed</option><option value="recent">Guests who ordered lately</option><option value="away">Guests who haven&apos;t ordered lately</option></Select>
      </Field>
      {f.who !== "all" && <Field label={f.who === "recent" ? "Ordered in the last (days)" : "No order for (days)"} error={audience.success ? undefined : audience.error.issues.slice(0, 1).map((i) => i.message)}><Input type="number" inputMode="numeric" min={1} max={OFFER_LIMITS.days} className="!w-28" value={f.days} onChange={(e) => up({ days: e.target.value })} /></Field>}
      <Field label="When"><Select value={f.later ? "later" : "now"} onChange={(e) => up({ later: e.target.value === "later" })}><option value="now">Now</option><option value="later">At a time</option></Select></Field>
      {f.later && <Field label="Date and time" hint="It starts within 5 minutes of this time" error={fieldError(res, "sendAt")}><Input type="datetime-local" className="!w-60" value={f.at} onChange={(e) => up({ at: e.target.value })} /></Field>}
      <div>
        <div className="mb-1 text-[13.5px] font-medium text-ink-soft">On the phone</div>
        <div className="rounded-lg border border-line bg-zebra p-3 text-[14px]" aria-label="How it looks on the phone"><b className="block break-words">{shop}: {f.title.trim() || "Title"}</b><span className="block break-words text-ink-soft">{f.body.trim() || "Message"}</span></div>
      </div>
      <Note>{count === null ? "Counting guests…" : `${guests(count)} now. Only guests who agreed are counted, and a guest gets one offer a day at most.`}</Note>
      <div className="flex justify-end"><Button type="submit" data-hotkey="save" disabled={busy || !ready}>{busy ? "Please wait…" : f.later ? "Set to send" : "Send now"}</Button></div>
    </form></>
  );
}
