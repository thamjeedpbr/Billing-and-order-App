"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { myWebChats, type WebChat } from "@/lib/services/ai-connections";
import { desktop } from "@/lib/desktop";
import { toast } from "@/components/ui/toast";
import { Icon } from "./icons";

/**
 * docs/26 › AI button. The top band's glinting AI button opens the AI apps this user connected to their own login:
 * none → Settings › AI assistants; one → that one; several → a small menu.
 * - Desktop app: the chat opens in the user's own browser (Chrome etc.). The old in-app panel couldn't keep the chat
 *   sites' sign-in (Google / email-link sign-in, passkeys), so it is no longer used; the browser keeps the login.
 * - A web browser: the chat opens in its own window on the right half of the screen. The chat sites cut the link to
 *   windows they're opened in, so another click opens another window.
 */

const HINT = "Start your message with @Quikpair ERP (or turn it on under + › Apps / Connectors) so it uses your shop's data.";
type State = { chats: WebChat[] | null };

let state: State = { chats: null };
const set = (p: Partial<State>) => { state = { ...state, ...p }; };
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
  const b = bridge();
  if (b) {
    void b.external(c.url).then((ok) => { if (ok) toast(`${c.label} opened in your browser. ${HINT}`); else toast(`Couldn't open ${c.label}. Update the desktop app and try again.`, "error"); });
  } else openWindow(c);
}

/** The top band's button. Rendered only for a user with ai.connect (and the module on), on the website and on a desktop
 * app whose data reaches the website (desktopReachesWebsite). */
export function AiButton() {
  const router = useRouter();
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
  const click = async () => {
    if (menu) { setMenu(null); return; }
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
        className={`ai-glint relative my-[7px] flex items-center gap-1.5 overflow-hidden rounded-full border px-3 text-[14.5px] font-semibold transition-colors ${menu ? "border-white bg-white text-brand" : "border-white/45 bg-white/10 text-white hover:bg-white/20"}`}>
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
