"use client";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { myWebChats, type WebChat } from "@/lib/services/ai-connections";
import { desktop } from "@/lib/desktop";
import { toast } from "@/components/ui/toast";
import { Icon } from "./icons";

/**
 * docs/26 › AI button (mock-up docs/mockups/ai-side-panel.html). The top band's glinting AI button opens the AI apps
 * this user connected to their own login: none → Settings › AI assistants; one → that one; several → a small menu.
 * - Desktop app: the real chat website in a panel on the right (up to half the window, drag the edge, Hide, show again).
 *   The page draws the panel's bar and an empty box; the app lays its own browser view exactly over the box
 *   (desktop/src/ai-panel.ts) — ChatGPT, Claude and Gemini refuse to be shown inside another website, so an <iframe>
 *   can't do it.
 * - A web browser: the chat opens in its own window on the right half of the screen. The chat sites cut the link to
 *   windows they're opened in, so another click opens another window; closing it is "Hide".
 */

const HINT = "Start your message with @Quikpair ERP (or turn it on under + › Apps / Connectors) so it uses your shop's data.";
const MIN_W = 340;
type Saved = { key: string | null; hidden: boolean; width: number };
type State = Saved & { chats: WebChat[] | null };

let state: State = { key: null, hidden: false, width: 0, chats: null };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  try { localStorage.setItem("ai.panel", JSON.stringify({ key: state.key, hidden: state.hidden, width: state.width } satisfies Saved)); } catch { /* private mode */ }
  subs.forEach((f) => f());
};
const useAi = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state, () => state);
const bridge = () => desktop()?.aiPanel;
const rememberLast = (key: string) => { try { localStorage.setItem("ai.last", key); } catch { /* ignore */ } };
const lastKey = () => { try { return localStorage.getItem("ai.last"); } catch { return null; } };

async function loadChats(): Promise<WebChat[] | null> {
  const r = await myWebChats({});
  if (!r.ok) { toast(r.error.message, "error"); return null; }
  // the one used last on this device first, then by last use
  const last = lastKey();
  const chats = [...r.data].sort((a, b) => (a.key === last ? -1 : b.key === last ? 1 : 0));
  set({ chats });
  return chats;
}

/** In a browser: its own window on the right half of this screen. */
function openWindow(c: WebChat) {
  const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
  const w = Math.max(420, Math.round(scr.availWidth / 2)), h = scr.availHeight;
  const left = (scr.availLeft ?? 0) + scr.availWidth - w, top = scr.availTop ?? 0;
  window.open(c.url, "_blank", `popup,noopener,noreferrer,left=${left},top=${top},width=${w},height=${h}`);
  toast(`${c.label} opened in its own window. ${HINT}`);
}

function openChat(c: WebChat) {
  rememberLast(c.key);
  if (bridge()) set({ key: c.key, hidden: false });
  else openWindow(c);
}

/** The top band's button. Rendered only for a user with ai.connect (and the module on), on the website and on a desktop
 * app whose data reaches the website (desktopReachesWebsite). */
export function AiButton() {
  const router = useRouter();
  const ai = useAi();
  const [menu, setMenu] = useState<WebChat[] | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(null); };
    // Esc stops here, so the global "Esc = back" key doesn't also leave the page
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setMenu(null); } };
    document.addEventListener("mousedown", off); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", key); };
  }, [menu]);
  // a panel to bring back: the chat left open is still one of this user's connected apps
  const inPanel = !!bridge() && !!ai.key && !!ai.chats?.some((c) => c.key === ai.key);
  const panelOpen = inPanel && !ai.hidden;

  const click = async () => {
    if (menu) { setMenu(null); return; }
    // the desktop panel is hidden: bring it back as it was
    if (inPanel && ai.hidden) { set({ hidden: false }); return; }
    if (panelOpen) { set({ hidden: true }); return; }
    setBusy(true);
    const chats = await loadChats().finally(() => setBusy(false));
    if (!chats) return;
    if (chats.length === 0) { router.push("/settings/ai"); return; }
    if (chats.length === 1) { openChat(chats[0]!); return; }
    setMenu(chats);
  };

  return (
    <div ref={box} className="relative flex items-stretch">
      <button onClick={click} disabled={busy} aria-haspopup="menu" aria-expanded={!!menu} title="AI assistant"
        className={`ai-glint relative my-[7px] flex items-center gap-1.5 overflow-hidden rounded-full border px-3 text-[14.5px] font-semibold transition-colors ${menu || panelOpen ? "border-white bg-white text-brand" : "border-white/45 bg-white/10 text-white hover:bg-white/20"} ${inPanel && ai.hidden ? "ai-glint-strong" : ""}`}>
        <Icon name="sparkles" className="ai-glint-icon h-[18px] w-[18px]" /><span className="hidden sm:inline">AI</span>
      </button>
      {menu && (
        <div role="menu" className="menu menu-right !top-full w-[300px] !rounded-t-none text-ink">
          <div className="px-2.5 pb-1 pt-1.5 text-[12px] font-semibold text-ink-soft">Open an AI assistant</div>
          {menu.map((c, i) => (
            <button key={c.key} role="menuitem" autoFocus={i === 0} onClick={() => { setMenu(null); openChat(c); }}
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-sel focus:bg-brand-soft focus:outline-none">
              <ChatMark k={c.key} />
              <div className="min-w-0 flex-1"><b className="block text-[13.5px] font-semibold">{c.label}</b>
                {c.access && <small className="block text-[12px] text-ink-soft">{c.access === "write" ? "Read & write" : "Read only"}</small>}</div>
              {i === 0 && <kbd className="kbd text-ink-soft">Enter</kbd>}
            </button>
          ))}
          <div className="mt-1 border-t border-line pt-1">
            <a href="/settings/ai" onClick={(e) => { e.preventDefault(); setMenu(null); router.push("/settings/ai"); }} className="!text-[13px] !text-accent">Connect another or manage</a>
          </div>
        </div>
      )}
    </div>
  );
}

const MARK: Record<string, { bg: string; t: string }> = { chatgpt: { bg: "#10a37f", t: "G" }, claude: { bg: "#c96442", t: "C" }, gemini: { bg: "#1a73e8", t: "G" }, perplexity: { bg: "#1f8a8a", t: "P" }, mistral: { bg: "#e8590c", t: "M" } };
function ChatMark({ k, small }: { k: string; small?: boolean }) {
  const m = MARK[k] ?? { bg: "#0B3D91", t: "AI" };
  return <i className={`flex shrink-0 items-center justify-center font-bold not-italic text-white ${small ? "h-5 w-5 rounded text-[10px]" : "h-[30px] w-[30px] rounded-lg text-[13px]"}`} style={{ background: m.bg }} aria-hidden>{m.t}</i>;
}

/**
 * Desktop app only: the panel beside the page. The app's browser view sits over `slot`; anything of ours that would
 * open over it (a dialog, a menu) makes the view step aside until it closes, because a native view is always on top.
 */
export function AiPanel({ off }: { off?: boolean }) {
  const ai = useAi();
  const [ready, setReady] = useState(false);
  const slot = useRef<HTMLDivElement>(null);
  const [covered, setCovered] = useState(false);
  const b = typeof window === "undefined" ? undefined : bridge();

  // restore the panel as it was left (desktop app)
  useEffect(() => {
    if (!bridge()) return;
    let saved: Partial<Saved> = {};
    try { saved = JSON.parse(localStorage.getItem("ai.panel") ?? "{}") as Partial<Saved>; } catch { /* ignore */ }
    state = { ...state, key: saved.key ?? null, hidden: saved.hidden ?? false, width: saved.width ?? 0 };
    const t = setTimeout(() => { setReady(true); if (state.key) void loadChats(); }, 0);
    return () => clearTimeout(t);
  }, []);

  // a dialog or menu of ours on screen: the view steps aside (it would cover it)
  useEffect(() => {
    if (!b) return;
    let raf = 0;
    const check = () => {
      raf = 0;
      const box = slot.current?.getBoundingClientRect();
      if (!box) return;
      setCovered([...document.querySelectorAll('[role="dialog"], [aria-modal="true"], .menu')].some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
      }));
    };
    const mo = new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(check); });
    mo.observe(document.body, { childList: true, subtree: true });
    check();
    return () => { mo.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, [b, ready, ai.key, ai.hidden]);

  // the panel's widest is half the window
  const [vw, setVw] = useState(0);
  useEffect(() => { const f = () => setVw(window.innerWidth); f(); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);

  const chat = ai.chats?.find((c) => c.key === ai.key) ?? null;
  const shown = !!b && ready && !!chat && !ai.hidden && !off;

  // lay the app's view over the slot; follow every size change
  useLayoutEffect(() => {
    if (!b) return;
    if (!shown || covered || !slot.current) { void b.hide(); return; }
    const el = slot.current;
    const send = () => { const r = el.getBoundingClientRect(); void b.show({ key: chat!.key, url: chat!.url, bounds: { x: r.left, y: r.top, width: r.width, height: r.height } }); };
    send();
    const ro = new ResizeObserver(send);
    ro.observe(el);
    window.addEventListener("resize", send);
    return () => { ro.disconnect(); window.removeEventListener("resize", send); };
  }, [b, shown, covered, chat]);
  useEffect(() => () => { void bridge()?.hide(); }, []);

  if (!b || !ready || !chat || off) return null;
  if (ai.hidden) {
    return (
      <button onClick={() => set({ hidden: false })} title={`Show ${chat.label}`}
        className="absolute right-0 top-1/2 z-20 flex h-24 w-[30px] -translate-y-1/2 items-center justify-center rounded-l-lg bg-brand text-[12.5px] font-semibold text-white [writing-mode:vertical-rl] hover:bg-brand-2">
        {chat.label} ‹
      </button>
    );
  }
  const max = Math.max(MIN_W, Math.round((vw || window.innerWidth) / 2));
  const width = Math.min(max, Math.max(MIN_W, ai.width || Math.round(max * 0.84)));
  return (
    <aside className="relative flex shrink-0 flex-col border-l border-line bg-white" style={{ width }}>
      <Grip width={width} max={max} />
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-[#f4f7fc] pl-3 pr-2">
        {(ai.chats?.length ?? 0) > 1 ? (
          <label className="flex h-[30px] items-center gap-2 rounded-md border border-line bg-white pl-2 pr-1 text-[13.5px] font-semibold">
            <ChatMark k={chat.key} small />
            <select value={chat.key} onChange={(e) => { rememberLast(e.target.value); set({ key: e.target.value }); }} aria-label="AI assistant" className="h-full bg-transparent pr-1 font-semibold !outline-none">
              {ai.chats!.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </label>
        ) : <span className="flex items-center gap-2 text-[13.5px] font-semibold"><ChatMark k={chat.key} small />{chat.label}</span>}
        <span className="truncate text-[12px] text-ink-soft" title={HINT}>with Quikpair ERP{chat.access ? ` · ${chat.access === "write" ? "Read & write" : "Read only"}` : ""}</span>
        <span className="ml-auto flex shrink-0 gap-0.5">
          <button onClick={() => void b.show({ key: chat.key, url: chat.url, reset: true, bounds: null })} className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-soft hover:bg-sel">New chat</button>
          {b.pasteLink && <button onClick={() => void pasteLink(chat)} title={`Signing in with email? Right-click the link in ${chat.label}'s email, choose Copy link, then press this: you're signed in here, not in your browser.`}
            className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-soft hover:bg-sel">Paste sign-in link</button>}
          <button onClick={() => void b.external(chat.url)} className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-soft hover:bg-sel">Open in browser</button>
          <button onClick={() => set({ hidden: true })} className="rounded-md px-2 py-1 text-[13px] font-semibold text-brand hover:bg-sel">Hide ›</button>
        </span>
      </div>
      <div ref={slot} className="relative min-h-0 flex-1">
        <p className="absolute inset-x-4 top-4 text-[13px] text-ink-soft">{covered ? "" : `Opening ${chat.label}… ${HINT}`}</p>
      </div>
    </aside>
  );
}

/**
 * "Paste sign-in link" (desktop app): a chat site that signs in by email (Claude's "click the link sent to …") sends a
 * link, and clicking it in the mail opens the user's browser, so the sign-in lands there. Copying the link and pressing
 * this opens it in the panel instead. The app reads the copied link itself and takes only one on that chat's site.
 */
async function pasteLink(chat: WebChat) {
  const r = await bridge()?.pasteLink?.({ key: chat.key, url: chat.url });
  if (!r) return;
  if (r.ok) { toast(`Opening the sign-in link in ${chat.label}…`); return; }
  toast(r.error === "no-link"
    ? `No ${chat.label} link copied. In ${chat.label}'s email, right-click the sign-in link, choose Copy link, then press Paste sign-in link again.`
    : `Open ${chat.label} in the panel first.`, "error");
}

/** Drag the panel's left edge: from 340 px to half the window. */
function Grip({ width, max }: { width: number; max: number }) {
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = width;
    const move = (ev: PointerEvent) => { state = { ...state, width: Math.min(max, Math.max(MIN_W, w0 + (x0 - ev.clientX))) }; subs.forEach((f) => f()); };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); set({}); document.body.style.cursor = ""; };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  return <div onPointerDown={start} role="separator" aria-orientation="vertical" aria-label="Resize the AI panel" className="absolute -left-1 inset-y-0 z-10 w-2 cursor-col-resize after:absolute after:left-[3px] after:top-1/2 after:h-9 after:w-0.5 after:-translate-y-1/2 after:rounded after:bg-ink-soft/60 hover:after:bg-accent" />;
}
