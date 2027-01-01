"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useLiveUpdates } from "@/lib/live-client";
import type { LiveChannel } from "@/lib/live";
import { fmtDate, fmtTime, money } from "@/lib/format";
import { showPhone } from "@/lib/phone-core";
import { useBusinessCountry, useTimeZone } from "@/components/phone/CountryContext";
import { Alert, Button, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { createContact } from "@/lib/services/contacts";
import { whatsappAssign, whatsappChat, whatsappChatsPage, whatsappDone, whatsappLink, whatsappReply, whatsappSendFile, whatsappSide } from "@/lib/services/whatsapp-actions";
import type { ChatRow, ChatSide, InboxFilter, Message } from "@/lib/services/whatsapp-inbox";
import { WA_UNREAD_EVENT } from "./UnreadBadge";

type Chat = { conversation: ChatRow | (Omit<ChatRow, "contactName" | "assignedName" | "windowOpen">); messages: Message[]; more: boolean; senders: Record<number, string> };
type Props = {
  initial: { filter: InboxFilter; q: string; rows: ChatRow[]; next: string | null; counts: Partial<Record<InboxFilter, number>> };
  chat: Chat | null; side: ChatSide | null; topic: LiveChannel;
  connection: { provider: string; number: string | null; name: string | null; status: string; lastError: string | null } | null;
  me: number; sym: string;
  can: { reply: boolean; template: boolean; assign: boolean; addCustomer: boolean; openContact: boolean };
};

const FILTERS: Array<[InboxFilter, string]> = [["all", "All"], ["unread", "Unread"], ["needs_reply", "Needs reply"], ["mine", "Mine"], ["unassigned", "Unassigned"], ["done", "Done"]];
const WINDOW_MS = 24 * 3600_000;
const leftOf = (lastIn: Date | string | null | undefined, now: number) => (lastIn ? WINDOW_MS - (now - new Date(lastIn).getTime()) : -1);
const hours = (ms: number) => (ms >= 3600_000 ? `${Math.floor(ms / 3600_000)} h` : `${Math.max(1, Math.ceil(ms / 60_000))} min`);
const initial = (s: string) => (/^\+?\d/.test(s) ? "+" : s.trim()[0]?.toUpperCase() ?? "?");
const ICON: Record<string, string> = { image: "📷", audio: "🎤", video: "🎬", document: "📄", sticker: "🙂", location: "📍", contacts: "👤" };

/** docs/31 §B4 — three columns: chats, the open chat with the reply box, and the customer beside it. */
export function Inbox({ initial: init, chat: chat0, side: side0, topic, connection, me, sym, can }: Props) {
  const tz = useTimeZone();
  const country = useBusinessCountry();
  const [filter, setFilter] = useState(init.filter);
  const [q, setQ] = useState(init.q);
  const [rows, setRows] = useState(init.rows);
  const [next, setNext] = useState(init.next);
  const [counts, setCounts] = useState(init.counts);
  const [chat, setChat] = useState<Chat | null>(chat0);
  const [side, setSide] = useState<ChatSide | null>(side0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  const openId = chat?.conversation.id ?? null;

  // keep the URL in step (back button, sharing a chat with a colleague) without a server round trip
  const setUrl = (o: { f?: InboxFilter; q?: string; c?: number | null }) => {
    const u = new URL(window.location.href);
    if (o.f !== undefined) { if (o.f === "all") u.searchParams.delete("f"); else u.searchParams.set("f", o.f); }
    if (o.q !== undefined) { if (o.q) u.searchParams.set("q", o.q); else u.searchParams.delete("q"); }
    if (o.c !== undefined) { if (o.c) u.searchParams.set("c", String(o.c)); else u.searchParams.delete("c"); }
    window.history.replaceState(null, "", u);
  };

  const loadList = useCallback(async (f: InboxFilter, text: string) => {
    const r = await whatsappChatsPage({ filter: f, q: text || undefined });
    if (!r.ok) return;
    setRows(r.data.rows); setNext(r.data.next); setCounts(r.data.counts);
  }, []);
  const loadChat = useCallback(async (id: number, withSide = true) => {
    const [r, sd] = await Promise.all([whatsappChat({ id }), withSide ? whatsappSide({ id }) : Promise.resolve(null)]);
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setChat(r.data);
    if (sd?.ok) setSide(sd.data);
    setRows((rs) => rs.map((x) => (x.id === id ? { ...x, unread: 0 } : x)));
    window.dispatchEvent(new Event(WA_UNREAD_EVENT));
  }, []);

  const refresh = useCallback(() => {
    void loadList(filter, q);
    if (openId && document.visibilityState === "visible") void loadChat(openId, false);
  }, [filter, q, openId, loadList, loadChat]);
  useLiveUpdates(topic, refresh);

  // search: wait for a pause in typing
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => { void loadList(filter, q); setUrl({ q }); }, 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickFilter = (f: InboxFilter) => { setFilter(f); setUrl({ f }); void loadList(f, q); };
  const open = (id: number) => { setUrl({ c: id }); void loadChat(id); };
  const more = async () => {
    if (!next) return;
    const r = await whatsappChatsPage({ filter, q: q || undefined, before: next });
    if (r.ok) { setRows((rs) => [...rs, ...r.data.rows.filter((x) => !rs.some((y) => y.id === x.id))]); setNext(r.data.next); }
  };

  const conv = chat?.conversation;
  const listRow = rows.find((r) => r.id === openId);
  const title = (r: { name: string | null; waId: string; contactName?: string | null }) => r.contactName || r.name || showPhone(`+${r.waId}`, country);

  return (
    <div className="-m-3 flex h-[calc(100%+1.5rem)] min-h-[520px] flex-col sm:-m-4 sm:h-[calc(100%+2rem)]">
      {!connection && <div className="m-3"><Alert tone="info">No WhatsApp number is connected for this business yet. Your provider connects it.</Alert></div>}
      {connection && connection.status !== "connected" && <div className="m-3 mb-0"><Alert>WhatsApp: {connection.lastError ?? "the number isn't connected right now"}. Messages may not arrive until your provider fixes it.</Alert></div>}
      <div className="grid min-h-0 flex-1 grid-cols-[300px_1fr_300px] border-t border-line max-xl:grid-cols-[280px_1fr] max-md:grid-cols-1">
        {/* chat list */}
        <div className={`flex min-h-0 flex-col border-r border-line bg-white ${openId ? "max-md:hidden" : ""}`}>
          <div className="border-b border-line-soft p-2.5">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or number…" aria-label="Search chats" data-search />
            <div className="mt-2 flex flex-wrap gap-1">
              {FILTERS.map(([k, label]) => (
                <button key={k} onClick={() => pickFilter(k)}
                  className={`rounded-full border px-2.5 py-0.5 text-[12.5px] ${filter === k ? "border-brand bg-brand text-white" : "border-line bg-white text-ink hover:bg-sel"}`}>
                  {label}{counts[k] ? <i className={`ml-1 not-italic ${filter === k ? "text-white/80" : "text-ink-soft"}`}>{counts[k]}</i> : null}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {rows.length === 0 && <div className="p-6 text-center text-[13px] text-ink-soft">{q ? "No chat matches." : filter === "all" ? "No chats yet. When a customer writes to your WhatsApp number it shows here." : "None here."}</div>}
            {rows.map((r) => {
              const left = leftOf(r.lastInboundAt, now);
              return (
                <button key={r.id} onClick={() => open(r.id)}
                  className={`flex w-full gap-2.5 border-b border-line-soft px-2.5 py-2 text-left ${r.id === openId ? "bg-brand-soft" : "hover:bg-sel"}`}>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft font-bold text-brand">{initial(title(r))}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2"><b className="truncate">{title(r)}</b><span className="ml-auto shrink-0 text-[11.5px] text-ink-soft">{r.lastMessageAt ? dayOrTime(r.lastMessageAt, now, tz) : ""}</span></span>
                    <span className="flex items-center gap-2"><span className={`truncate text-[13px] ${r.unread ? "text-ink" : "text-ink-soft"}`}>{r.lastPreview ?? ""}</span>
                      {r.unread > 0 && <span className="ml-auto shrink-0 rounded-full bg-brand px-1.5 text-[11px] font-bold text-white">{r.unread}</span>}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px]">
                      {r.contactId ? <span className="rounded bg-brand-soft px-1.5 text-accent-2">{r.contactName ? "Customer" : "Linked"}</span> : <span className="rounded bg-[#eef0f3] px-1.5 text-ink-soft">Not a customer yet</span>}
                      {r.status === "open" && (left > 0 ? <span className="text-ink-soft">{hours(left)} left</span> : <span className="text-ink-soft">Closed · template only</span>)}
                      {r.assignedName && <span className="ml-auto text-ink-soft">{r.assignedUserId === me ? "You" : r.assignedName}</span>}
                    </span>
                  </span>
                </button>
              );
            })}
            {next && <div className="p-2 text-center"><Button variant="secondary" onClick={more}>Show older chats</Button></div>}
          </div>
        </div>

        {/* the open chat */}
        {conv ? (
          <Thread key={conv.id} chat={chat!} name={title({ ...conv, contactName: side?.contact?.name ?? listRow?.contactName })} now={now} tz={tz} can={can} me={me}
            staff={side?.staff ?? null} assignedName={listRow?.assignedName ?? null}
            onBack={() => { setChat(null); setSide(null); setUrl({ c: null }); }}
            onChanged={() => { void loadChat(conv.id); void loadList(filter, q); }} />
        ) : (
          <div className="flex items-center justify-center bg-app text-[13.5px] text-ink-soft max-md:hidden">Pick a chat on the left.</div>
        )}

        {/* the customer beside it */}
        {conv && side && (
          <SidePanel side={side} conv={conv} sym={sym} tz={tz} can={can} name={conv.name} onLinked={() => { void loadChat(conv.id); void loadList(filter, q); }} />
        )}
      </div>
    </div>
  );
}

function dayOrTime(d: Date | string, now: number, tz: string) {
  const t = new Date(d);
  return fmtDate(t, tz) === fmtDate(now, tz) ? fmtTime(t, tz) : now - t.getTime() < 7 * 86400_000 ? t.toLocaleDateString("en-IN", { weekday: "short", timeZone: tz }) : fmtDate(t, tz);
}

function Thread({ chat, name, now, tz, can, me, staff, assignedName, onBack, onChanged }: {
  chat: Chat; name: string; now: number; tz: string; can: Props["can"]; me: number; staff: ChatSide["staff"]; assignedName: string | null;
  onBack: () => void; onChanged: () => void;
}) {
  const conv = chat.conversation;
  const country = useBusinessCountry();
  const left = leftOf(conv.lastInboundAt, now);
  const box = useRef<HTMLDivElement>(null);
  const lastId = chat.messages.at(-1)?.id;
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [lastId]);
  const [assignOpen, setAssignOpen] = useState(false);

  const assign = async (userId: number | null) => {
    setAssignOpen(false);
    const r = await whatsappAssign({ id: conv.id, userId });
    if (!r.ok) toast(r.error.message, "error"); else onChanged();
  };
  const done = async () => {
    const r = await whatsappDone({ id: conv.id, done: conv.status !== "done" });
    if (!r.ok) toast(r.error.message, "error"); else { toast(conv.status === "done" ? "Chat opened again" : "Marked done"); onChanged(); }
  };

  return (
    <div className="flex min-h-0 flex-col bg-app">
      <div className="flex items-center gap-2.5 border-b border-line bg-white px-3 py-2 max-sm:flex-wrap max-sm:gap-y-2">
        <button onClick={onBack} className="-my-1 px-1.5 text-[22px] leading-none md:hidden" aria-label="Back to chats">‹</button>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft font-bold text-brand">{initial(name)}</span>
        <div className="min-w-0 max-sm:flex-1"><b className="block truncate">{name}</b><span className="block truncate text-[12px] text-ink-soft">{showPhone(`+${conv.waId}`, country)}{conv.name && conv.name !== name ? ` · ${conv.name}` : ""}</span></div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 max-sm:w-full max-sm:[&>:first-child]:mr-auto">
          {left > 0 ? <span className="rounded bg-brand-soft px-2 py-0.5 text-[12px] text-accent-2">Free replies for {hours(left)}</span>
            : <span className="rounded bg-[#eef0f3] px-2 py-0.5 text-[12px] text-ink-soft">{conv.lastInboundAt ? `Closed ${hours(-left)} ago` : "Closed"}</span>}
          <div className="relative">
            <Button variant="secondary" onClick={() => (can.assign && staff ? setAssignOpen((o) => !o) : assign(conv.assignedUserId === me ? null : me))}>
              {can.assign && staff ? `${assignedName ? (conv.assignedUserId === me ? "You" : assignedName) : "Assign"} ▾` : conv.assignedUserId === me ? "Leave" : "Take"}
            </Button>
            {assignOpen && staff && (
              <div className="menu menu-right !top-full max-h-72 overflow-auto">
                <button onClick={() => assign(me)}>Me</button>
                {conv.assignedUserId && <button onClick={() => assign(null)}>Nobody</button>}
                <hr className="my-1 border-line-soft" />
                {staff.filter((u) => u.id !== me).map((u) => <button key={u.id} onClick={() => assign(u.id)} className={u.id === conv.assignedUserId ? "font-semibold" : ""}>{u.name}</button>)}
              </div>
            )}
          </div>
          <Button variant="secondary" onClick={done}>{conv.status === "done" ? "Open again" : "Done"}</Button>
        </div>
      </div>

      <div ref={box} className="min-h-0 flex-1 overflow-auto px-4 py-3">
        {chat.messages.length === 0 && <div className="py-8 text-center text-[13px] text-ink-soft">No messages.</div>}
        {chat.messages.map((m, i) => {
          const day = fmtDate(m.sentAt, tz);
          const prev = i > 0 ? fmtDate(chat.messages[i - 1]!.sentAt, tz) : "";
          const sep = day !== prev ? (<div key={`d${m.id}`} className="my-2 text-center"><span className="rounded-full bg-white px-2.5 py-0.5 text-[11.5px] text-ink-soft shadow-sm">{day === fmtDate(now, tz) ? "Today" : day}</span></div>) : null;
          return (
            <div key={m.id}>
              {sep}
              <Bubble m={m} tz={tz} by={m.direction === "out" ? (m.source === "business_app" ? "From the phone" : m.source === "staff" ? (m.sentByUserId ? chat.senders[m.sentByUserId] ?? null : null) : m.source === "system" ? "Automatic" : null) : null} />
            </div>
          );
        })}
      </div>

      {can.reply ? <Compose convId={conv.id} open={left > 0} canTemplate={can.template} onSent={onChanged} /> : (
        <div className="border-t border-line bg-white px-3 py-2.5 text-[13px] text-ink-soft">You can read this chat; replying needs the &ldquo;Reply in chats&rdquo; permission.</div>
      )}
    </div>
  );
}

function Bubble({ m, tz, by }: { m: Message; tz: string; by: string | null }) {
  const out = m.direction === "out";
  const src = m.mediaKey ? `/api/whatsapp/media/${m.id}` : null;
  const caption = m.body && !(m.type !== "text" && m.body === m.mediaName) ? m.body : null;
  const tick = !out ? null : m.status === "read" ? <span className="text-accent">✓✓</span> : m.status === "delivered" ? "✓✓" : m.status === "sent" ? "✓" : m.status === "failed" ? null : "🕓";
  return (
    <div className={`my-1 flex ${out ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[75%] rounded-lg px-2.5 py-1.5 text-[13.5px] shadow-sm ${out ? (m.source === "business_app" ? "border border-dashed border-[#c9d9f8] bg-[#f4f8ff]" : "bg-brand-soft") : "bg-white"}`}>
        {m.type === "image" || m.type === "sticker" ? (src ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={m.mediaName ?? "Photo"} className="mb-1 max-h-64 rounded" /></a> : <div className="mb-1 rounded bg-[#eef0f3] px-3 py-6 text-center text-ink-soft">📷 Photo{m.mediaRef ? " — loading…" : ""}</div>)
          : m.type === "audio" ? (src ? <audio controls src={src} className="h-9 max-w-64" /> : <div className="text-ink-soft">🎤 Voice message{m.mediaRef ? " — loading…" : ""}</div>)
          : m.type === "video" ? (src ? <video controls src={src} className="max-h-64 rounded" /> : <div className="text-ink-soft">🎬 Video{m.mediaRef ? " — loading…" : ""}</div>)
          : m.type === "document" ? (
            <a href={src ?? undefined} target="_blank" rel="noreferrer" className={`mb-0.5 flex items-center gap-2 rounded border border-line-soft bg-white px-2 py-1.5 ${src ? "hover:bg-sel" : "pointer-events-none"}`}>
              <span className="rounded bg-brand px-1.5 py-0.5 text-[10.5px] font-bold text-white">{(m.mediaName?.split(".").pop() ?? "FILE").toUpperCase().slice(0, 4)}</span>
              <span className="truncate font-semibold">{m.mediaName ?? "Document"}</span>{!src && <span className="text-[12px] text-ink-soft">loading…</span>}
            </a>)
          : m.type !== "text" && !caption ? <span className="text-ink-soft">{ICON[m.type] ?? "•"} {m.type[0]!.toUpperCase() + m.type.slice(1)}</span> : null}
        {caption && <div className="whitespace-pre-wrap break-words">{caption}</div>}
        <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-ink-soft">
          {by && <span className="mr-auto">{by}</span>}
          <span>{fmtTime(m.sentAt, tz)}</span>{tick && <span>{tick}</span>}
        </div>
        {m.status === "failed" && <div className="mt-0.5 text-[12px] text-stop">Not sent{m.error ? `: ${m.error}` : ""}</div>}
      </div>
    </div>
  );
}

function Compose({ convId, open, canTemplate, onSent }: { convId: number; open: boolean; canTemplate: boolean; onSent: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  if (!open) return (
    <div className="flex items-center gap-3 border-t border-line bg-white px-3 py-2.5">
      <div className="min-w-0"><b className="block text-[13.5px]">More than 24 hours since they last wrote</b>
        <span className="block text-[12.5px] text-ink-soft">Only an approved template can be sent now{canTemplate ? ". Meta charges for it." : " — ask someone who may send templates."}</span></div>
      <Button className="ml-auto" disabled title="Templates come in the next step (W2)">Send a template…</Button>
    </div>
  );
  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    const r = await whatsappReply({ id: convId, text: t });
    setBusy(false);
    if (!r.ok) { toast(r.error.message, "error"); onSent(); return; }
    setText(""); onSent();
  };
  const sendFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    const r = await whatsappSendFile({ id: convId, file: f, caption: text.trim() || null });
    setBusy(false);
    if (file.current) file.current.value = "";
    if (!r.ok) { toast(r.error.fieldErrors?.file?.[0] ?? r.error.message, "error"); onSent(); return; }
    setText(""); onSent();
  };
  return (
    <div className="border-t border-line bg-white px-3 py-2">
      <div className="mb-1.5 flex gap-1.5">
        <Button variant="secondary" onClick={() => file.current?.click()} disabled={busy}>📎 Photo / PDF</Button>
        <input ref={file} type="file" accept="image/jpeg,image/png,application/pdf" className="hidden" onChange={(e) => void sendFile(e.target.files?.[0])} />
      </div>
      <div className="flex items-end gap-2">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(5, Math.max(1, text.split("\n").length))} maxLength={4096}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          placeholder="Type a reply… (Enter sends · Shift+Enter new line)" aria-label="Reply"
          className="min-h-9 flex-1 resize-none rounded-md border border-line px-2.5 py-1.5 text-[13.5px] outline-none focus:border-brand" />
        <Button onClick={send} disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</Button>
      </div>
    </div>
  );
}

function SidePanel({ side, conv, sym, tz, can, name, onLinked }: { side: ChatSide; conv: Chat["conversation"]; sym: string; tz: string; can: Props["can"]; name: string | null; onLinked: () => void }) {
  const country = useBusinessCountry();
  const [adding, setAdding] = useState(false);
  const c = side.contact;
  const bal = c ? Number(c.balance) : 0;
  const head = "flex items-center gap-2 border-b border-line-soft px-3 py-2 text-[13px] font-semibold";
  return (
    <div className="min-h-0 overflow-auto border-l border-line bg-white max-xl:hidden">
      {c ? (
        <div className="border-b border-line">
          <div className={head}>{c.name}<span className="rounded bg-brand-soft px-1.5 text-[11.5px] font-normal text-accent-2">{c.kind === "supplier" ? "Supplier" : c.kind === "both" ? "Customer · supplier" : "Customer"}</span>
            {can.openContact && <Link href={`/contacts/${c.id}`} className="ml-auto text-[12.5px] font-normal text-brand hover:underline">Open</Link>}</div>
          <dl className="grid grid-cols-[86px_1fr] gap-y-1 px-3 py-2 text-[13px]">
            <dt className="text-ink-soft">Mobile</dt><dd>{showPhone(c.mobile, country) || "—"}</dd>
            <dt className="text-ink-soft">Balance</dt><dd className={bal > 0.005 ? "font-semibold text-stop" : ""}>{Math.abs(bal) <= 0.005 ? "Nothing due" : bal > 0 ? `${money(bal, sym)} ${c.kind === "supplier" ? "we owe" : "due"}` : `${money(-bal, sym)} advance`}</dd>
            {c.group && <><dt className="text-ink-soft">Group</dt><dd>{c.group}</dd></>}
          </dl>
        </div>
      ) : (
        <div className="border-b border-line">
          <div className={head}>Not a customer yet</div>
          <div className="px-3 py-2 text-[13px]">
            <p className="text-ink-soft">No customer or supplier has this number.</p>
            {can.addCustomer && <Button className="mt-2" onClick={() => setAdding(true)}>Add as customer</Button>}
          </div>
        </div>
      )}
      {c && (
        <div className="border-b border-line">
          <div className={head}>{c.kind === "supplier" ? "Last purchases" : "Last bills"}</div>
          {side.bills.length === 0 ? <div className="px-3 py-2 text-[13px] text-ink-soft">None yet.</div> : (
            <table className="w-full text-[13px]"><tbody>{side.bills.map((b) => (
              <tr key={b.id} className="border-b border-line-soft last:border-0">
                <td className="px-3 py-1.5">{b.no ?? `#${b.id}`}<span className="block text-[11.5px] text-ink-soft">{fmtDate(b.date, tz)}</span></td>
                <td className="py-1.5 text-right tabular-nums">{money(b.total, sym)}</td>
                <td className="px-3 py-1.5 text-right"><span className={`rounded px-1.5 text-[11.5px] ${b.status === "paid" ? "bg-brand-soft text-accent-2" : "bg-stop-soft text-stop"}`}>{b.status === "paid" ? "Paid" : b.status === "partial" ? "Part" : "Due"}</span></td>
              </tr>
            ))}</tbody></table>
          )}
        </div>
      )}
      <div className="border-b border-line opacity-60">
        <div className={head}>Order from this chat<span className="rounded bg-[#eef0f3] px-1.5 text-[11px] font-normal text-ink-soft">Coming</span></div>
        <div className="px-3 py-2 text-[12.5px] text-ink-soft">Your connected AI assistant will read the chat (text, the photo of a list) and make a draft order here for you to check.</div>
      </div>
      <div>
        <div className={head}>Chat</div>
        <dl className="grid grid-cols-[86px_1fr] gap-y-1 px-3 py-2 text-[13px]">
          <dt className="text-ink-soft">Status</dt><dd>{conv.status === "done" ? "Done" : "Open"}</dd>
          {side.number && <><dt className="text-ink-soft">Number</dt><dd>{showPhone(side.number.display, country) || "—"} <span className="text-ink-soft">via {side.number.provider === "meta" ? "Meta" : "Quikpair"}</span></dd></>}
        </dl>
      </div>
      {adding && <AddCustomer convId={conv.id} waId={conv.waId} name={name} onClose={() => setAdding(false)} onDone={() => { setAdding(false); onLinked(); }} />}
    </div>
  );
}

function AddCustomer({ convId, waId, name, onClose, onDone }: { convId: number; waId: string; name: string | null; onClose: () => void; onDone: () => void }) {
  const [first, setFirst] = useState(name ?? "");
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr({}); setMsg(null);
    const r = await createContact({ kind: "customer", entityType: "individual", firstName: first.trim(), mobile: `+${waId}`, gstType: "unregistered", openingBalance: 0, openingBalanceType: "receivable",
      whatsappOptOut: false, billing: { label: "Billing" }, shipping: { label: "Shipping", sameAsBilling: true } });
    if (!r.ok) { setBusy(false); setErr(r.error.fieldErrors ?? {}); setMsg(r.error.fieldErrors ? null : r.error.message); return; }
    const l = await whatsappLink({ id: convId, contactId: r.data.id });
    setBusy(false);
    if (!l.ok) { setMsg(l.error.message); return; }
    toast("Customer added"); onDone();
  };
  return (
    <Modal title="Add as customer" onClose={onClose} width="w-[420px]">
      <div className="flex flex-col gap-3">
        {msg && <Alert>{msg}</Alert>}
        <Field label="Name" error={err.firstName} required><Input value={first} onChange={(e) => setFirst(e.target.value)} autoFocus maxLength={120} /></Field>
        <Field label="Mobile" error={err.mobile} hint="The WhatsApp number this chat is from."><Input value={`+${waId}`} readOnly /></Field>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={busy || !first.trim()}>{busy ? "Saving…" : "Add customer"}</Button></div>
      </div>
    </Modal>
  );
}
