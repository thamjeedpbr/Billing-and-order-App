"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * Thin progress bar under the title bar during client navigations (desktop-app "busy" cue).
 * Starts on internal link / row-click / GET-form submit, finishes when the URL actually changes.
 */
export function NavigationProgress() {
  const pathname = usePathname(); const search = useSearchParams();
  const [state, setState] = useState<"idle" | "loading" | "done">("idle");
  const target = useRef<string | null>(null);
  useEffect(() => {
    const start = (href: string) => { if (href === location.pathname + location.search) return; target.current = href; setState("loading"); };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const el = e.target as HTMLElement;
      const a = el.closest<HTMLAnchorElement>("a[href]");
      if (a && a.origin === location.origin && !a.target && !a.hasAttribute("download") && !a.href.includes("#")) return start(a.pathname + a.search);
      if (el.closest("a,button,input,select,label,dialog")) return;
      const tr = el.closest<HTMLElement>("tr[data-href]"); if (tr?.dataset.href) start(tr.dataset.href);
    };
    const onSubmit = (e: SubmitEvent) => { const f = e.target as HTMLFormElement; if (!f.action || (f.method || "get").toLowerCase() === "get" && !f.hasAttribute("data-hotkey-form")) setState("loading"); };
    document.addEventListener("click", onClick, true); document.addEventListener("submit", onSubmit, true);
    return () => { document.removeEventListener("click", onClick, true); document.removeEventListener("submit", onSubmit, true); };
  }, []);
  // URL changed → the new page is on screen ("adjust state during render" pattern, then fade out).
  const key = pathname + "?" + search.toString();
  const [prevKey, setPrevKey] = useState(key);
  if (key !== prevKey) { setPrevKey(key); if (state === "loading") setState("done"); }
  useEffect(() => { if (state !== "done") return; const t = setTimeout(() => setState("idle"), 250); return () => clearTimeout(t); }, [state]);
  // Safety: never show a bar forever (e.g. navigation blocked by a dialog).
  useEffect(() => { if (state !== "loading") return; const t = setTimeout(() => setState("idle"), 15000); return () => clearTimeout(t); }, [state]);
  if (state === "idle") return null;
  return <div className={`pointer-events-none fixed inset-x-0 top-0 z-[200] h-[3px] ${state === "done" ? "nav-progress-done" : "nav-progress"}`} aria-hidden />;
}
