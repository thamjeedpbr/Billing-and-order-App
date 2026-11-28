"use client";
import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";

type Row = [key: string, what: string];

/** What the global hotkeys (AppShell) do with each data-hotkey button a page draws. */
const HOTKEY: Record<string, Row> = {
  new: ["F2", "new"], pay: ["F8", "pay"], search: ["F3", "search"], save: ["Ctrl+S", "save"], minimise: ["Alt+M", "minimise to the dock"], cancel: ["Esc", "close / back"],
};

/** Read the open page: its own keys (data-keyhelp="P|print", data-hotkey buttons) and the app-wide ones that apply here. */
function collect(allowed: string[]): { page: Row[]; app: Row[] } {
  const page = new Map<string, string>();
  const visible = (el: Element) => (el as HTMLElement).offsetParent !== null || (el as HTMLElement).style.display === "contents" || getComputedStyle(el).display === "contents";
  for (const el of document.querySelectorAll<HTMLElement>("[data-keyhelp]")) {
    if (!visible(el) || (el.dataset.key && !el.querySelector("a[href],button"))) continue;
    const [k, what] = (el.dataset.keyhelp ?? "").split("|");
    if (k && what && !page.has(k)) page.set(k, what);
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-hotkey]")) {
    const r = HOTKEY[el.dataset.hotkey ?? ""];
    if (r && el.offsetParent !== null && !page.has(r[0])) page.set(r[0], r[1]);
  }
  const has = (href: string) => allowed.includes(href);
  const app: Row[] = [
    ["Alt+N", "Actions: make anything"],
    ...(has("/money/receive") ? [["Alt+R", "receive payment"] as Row] : []),
    ...(has("/money/pay") ? [["Alt+P", "make payment"] as Row] : []),
    ...(has("/expenses/new") ? [["Alt+X", "add expense"] as Row] : []),
    ...(has("/pos") ? [["F4", "sell at the counter"] as Row] : []),
    ["Ctrl+B", "show or hide the menu"],
    ["?", "this list"],
  ];
  return { page: [...page], app };
}

/** "?" anywhere (not while typing): the keys of this page and of the whole app. */
export function KeySheet({ allowed }: { allowed: string[] }) {
  const [rows, setRows] = useState<{ page: Row[]; app: Row[] } | null>(null);
  const allowRef = useRef(allowed);
  useEffect(() => { allowRef.current = allowed; }, [allowed]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || document.querySelector("dialog[open], [aria-modal='true'], [role='menu']")) return;
      if (window.location.pathname.startsWith("/pos")) return; // the counter has its own key strip
      e.preventDefault(); setRows(collect(allowRef.current));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!rows) return null;
  const list = (title: string, r: Row[]) => r.length > 0 && (
    <section>
      <h3 className="mb-1.5 text-[13px] font-semibold text-ink-soft">{title}</h3>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-[14px]">
        {r.map(([k, w]) => <div key={k} className="contents"><dt><span className="kbd">{k}</span></dt><dd>{w}</dd></div>)}
      </dl>
    </section>
  );
  return (
    <Modal title="Keyboard keys" onClose={() => setRows(null)} width="w-[560px]">
      <div className="grid gap-5 sm:grid-cols-2">
        {list("On this page", rows.page)}
        {list("Anywhere", rows.app)}
      </div>
    </Modal>
  );
}
