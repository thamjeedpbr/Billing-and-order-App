"use client";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, Input, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useBusinessCountry } from "@/components/phone/CountryContext";
import { MESSAGES, MESSAGE_WORDS, fillMessage, messageProblem, sampleVars, type MessageKey } from "@/lib/message-templates";
import { messageAiPrompt } from "@/lib/message-ai-prompt";
import { saveMessageTemplateAction } from "@/app/(app)/settings/message-templates/actions";

const PATH = "/settings/message-templates";

/**
 * The list on the left, the picked message on the right (mock-up: docs/mockups/message-templates.html). The picked one is
 * in the address (`?m=repair.ready`), so other screens can link to it; phones show the list first and the message over it,
 * and their Back button returns to the list. Text typed into one message is kept while looking at another.
 */
export function MessageTemplatesForm({ keys, initial, shop, sym }: { keys: MessageKey[]; initial: Partial<Record<MessageKey, string>>; shop: string; sym: string }) {
  const router = useRouter(), country = useBusinessCountry(), box = useRef<HTMLTextAreaElement>(null);
  const asked = useSearchParams().get("m") as MessageKey | null;
  const open = !!asked && keys.includes(asked), key = open ? asked : keys[0]!;
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState<Partial<Record<MessageKey, string>>>({});
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [ai, setAi] = useState(false);

  const savedText = (k: MessageKey) => saved[k] ?? MESSAGES[k].text;
  const textOf = (k: MessageKey) => draft[k] ?? savedText(k);
  const changed = (k: MessageKey) => textOf(k) !== savedText(k);
  const d = MESSAGES[key], text = textOf(key), problem = messageProblem(key, text) ?? err;
  const write = (t: string) => { setErr(null); setDraft((x) => ({ ...x, [key]: t })); };

  const pick = (k: MessageKey) => {
    setErr(null);
    // phones step into the message (Back returns to the list); on a wide screen looking around is one page
    const url = `${PATH}?m=${k}`;
    if (window.matchMedia("(max-width: 767px)").matches) { window.history.pushState(null, "", url); window.scrollTo(0, 0); document.querySelector("main")?.scrollTo(0, 0); } else window.history.replaceState(null, "", url);
  };
  const insert = (word: string) => {
    const t = box.current; if (!t) return;
    const at = t.selectionStart + word.length + 2;
    write(`${text.slice(0, t.selectionStart)}{${word}}${text.slice(t.selectionEnd)}`);
    requestAnimationFrame(() => { t.focus(); t.setSelectionRange(at, at); });
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (problem) { box.current?.focus(); return; }
    if (!changed(key)) return;
    start(async () => {
      const r = await saveMessageTemplateAction({ key, text });
      if (!r.ok) { setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") : r.error.message); return; }
      setSaved((x) => ({ ...x, [key]: r.data.text }));
      setDraft((x) => { const rest = { ...x }; if (rest[key] === text) delete rest[key]; return rest; });
      toast(`${d.label} message saved`); router.refresh();
    });
  };

  const find = q.trim().toLowerCase();
  const shown = keys.filter((k) => `${MESSAGES[k].group} ${MESSAGES[k].label}`.toLowerCase().includes(find));
  const groups = [...new Set(shown.map((k) => MESSAGES[k].group))];
  const example = country.phoneValidation?.example;
  const samples = (k: MessageKey) => sampleVars(k, (n) => fmt(n, sym), { shop, shop_phone: example ? `+${country.dialCode} ${example}` : undefined });
  const preview = fillMessage(text, samples(key));

  const ofGroup = keys.filter((k) => MESSAGES[k].group === d.group);
  const copyForAi = async (which: MessageKey[]) => {
    try { await navigator.clipboard.writeText(messageAiPrompt(which, textOf, samples)); } catch { toast("Couldn't copy. Please try again.", "error"); return; }
    setAi(false); toast("Copied. Paste it into ChatGPT or any AI agent.");
  };

  return (
    <div className="grid items-start gap-3 md:grid-cols-[280px_minmax(0,1fr)]">
      <nav aria-label="Messages" className={`gbox !p-2 ${open ? "max-md:hidden" : ""}`}>
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search messages" aria-label="Search messages" data-hotkey="search" />
        <Button type="button" variant="secondary" onClick={() => setAi(true)} className="mt-2 w-full md:hidden max-md:!h-11">Copy for AI</Button>
        {groups.map((g) => (
          <div key={g}>
            <h2 className="px-2 pb-1 pt-3 text-[13px] font-medium text-ink-soft">{g}</h2>
            {shown.filter((k) => MESSAGES[k].group === g).map((k) => (
              <button key={k} type="button" onClick={() => pick(k)} aria-current={k === key || undefined}
                className={`flex min-h-[34px] w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[14px] font-medium max-md:min-h-11 max-md:text-[15px] ${k === key ? "md:bg-brand-soft md:font-semibold md:text-accent-2" : "hover:bg-zebra"}`}>
                {MESSAGES[k].label}
                {changed(k) ? <Tag>Not saved</Tag> : savedText(k) !== MESSAGES[k].text ? <Tag>Edited</Tag> : null}
              </button>
            ))}
          </div>
        ))}
        {!shown.length && <p className="px-2 py-4 text-[13px] text-ink-soft">No message found</p>}
      </nav>

      <form data-hotkey-form onSubmit={save} className={`gbox !p-0 md:sticky md:top-[50px] ${open ? "" : "max-md:hidden"}`}>
        <div className="grid gap-4 p-4 max-md:p-3 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="flex min-w-0 flex-col gap-2.5">
            <button type="button" onClick={() => { setErr(null); window.history.replaceState(null, "", PATH); }} className="min-h-11 self-start text-[14px] font-medium text-accent md:hidden">‹ All messages</button>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><h2 className="text-[16px] font-semibold">{d.group}: {d.label}</h2><p className="text-[13px] text-ink-soft">{d.when}</p></div>
              <Button type="button" variant="secondary" onClick={() => setAi(true)} className="shrink-0 max-md:!h-11">Copy for AI</Button>
            </div>
            <Textarea ref={box} rows={7} value={text} onChange={(e) => write(e.target.value)} aria-label="Message" aria-invalid={!!problem} aria-describedby="message-problem" className="max-md:!h-44" />
            <p id="message-problem" aria-live="polite" className="text-[13px] font-medium text-stop empty:hidden">{problem}</p>
            <h3 className="text-[13.5px] font-semibold">Tap to insert</h3>
            <div className="flex flex-wrap gap-1.5">
              {d.words.map((w) => <button key={w} type="button" onClick={() => insert(w)} className="min-h-8 rounded-md border border-line bg-white px-2.5 text-[13px] font-medium text-accent hover:border-accent hover:bg-brand-soft max-md:min-h-11">{MESSAGE_WORDS[w]!.label}</button>)}
            </div>
            {text !== d.text && <button type="button" onClick={() => write(d.text)} className="self-start text-[13px] font-medium text-accent hover:underline max-md:min-h-11">Put back the standard text</button>}
          </div>
          <div className="flex min-w-0 flex-col gap-2.5">
            <h3 className="text-[13.5px] font-semibold">What the {d.group === "Purchases" ? "supplier" : d.group === "Staff" ? "staff member" : "customer"} sees</h3>
            <div className="min-h-36 rounded-lg bg-brand-soft p-3.5"><div className="whitespace-pre-wrap rounded-lg rounded-br-sm bg-white px-3 py-2.5 text-[13.5px] [overflow-wrap:anywhere]">
              {preview.split(/(https?:\/\/\S+)/).map((p, i) => (i % 2 ? <span key={i} className="text-accent">{p}</span> : p))}</div></div>
            {d.auto && <p className="rounded-lg bg-zebra px-3 py-2 text-[13px] text-ink-soft">This is for messages staff send. Automatic WhatsApp messages use the template approved in Meta.</p>}
          </div>
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-line-soft px-4 py-2.5 max-md:px-3">
          <span aria-live="polite" className="text-[13px] text-ink-soft">{changed(key) ? "Not saved yet" : ""}</span>
          <Button type="submit" disabled={busy || !changed(key) || !!problem} hotkey="Ctrl+S" className="max-md:!h-11">{busy ? "Saving…" : "Save"}</Button>
        </div>
      </form>

      {ai && (
        <Modal title="Copy for AI" onClose={() => setAi(false)} width="w-[420px]">
          <p className="mb-3 text-[13px] text-ink-soft">Copies the messages, what each {"{word}"} means and the rules. Paste it into ChatGPT or any AI agent, then change the language and tone at the end.</p>
          <div className="flex flex-col gap-2">
            <Button type="button" onClick={() => copyForAi([key])} className={`max-md:!h-11 ${open ? "" : "max-md:hidden"}`}>Only “{d.label}”</Button>
            {ofGroup.length > 1 && <Button type="button" variant="secondary" onClick={() => copyForAi(ofGroup)} className={`max-md:!h-11 ${open ? "" : "max-md:hidden"}`}>All {ofGroup.length} {d.group} messages</Button>}
            <Button type="button" variant="secondary" onClick={() => copyForAi(keys)} className="max-md:!h-11">All {keys.length} messages</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Tag({ children }: { children: string }) { return <span className="shrink-0 rounded-md bg-brand-soft px-1.5 py-px text-[12px] font-medium text-accent-2">{children}</span>; }
