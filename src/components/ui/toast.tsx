"use client";
import { useEffect, useState } from "react";

type Toast = { id: number; tone: "success" | "error" | "info"; text: string };
/** Fire from anywhere on the client: toast("Saved", "success"). Rendered by <ToastHost /> in the shell. */
export function toast(text: string, tone: Toast["tone"] = "success") {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, tone } }));
}

export function ToastHost() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<Omit<Toast, "id">>).detail; const id = Date.now() + Math.random();
      setItems((x) => [...x, { id, ...d }]);
      setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), d.tone === "error" ? 6000 : 3000);
    };
    window.addEventListener("app:toast", on); return () => window.removeEventListener("app:toast", on);
  }, []);
  if (!items.length) return null;
  return (
    // Above every sheet (the counter's go up to z-[210]): a failed save must never be hidden behind the sheet that caused it.
    <div className="pointer-events-none fixed right-4 top-10 z-[300] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`pointer-events-auto flex items-start gap-2 rounded-lg border border-line border-l-4 bg-white px-3 py-2.5 shadow-[0_8px_24px_rgba(16,24,40,.16)] ${t.tone === "error" ? "border-l-stop text-[14.5px] font-medium" : t.tone === "success" ? "border-l-accent text-[13px]" : "border-l-brand text-[13px]"}`}>
          <span className="font-bold">{t.tone === "success" ? "✓" : t.tone === "error" ? "✕" : "i"}</span>
          <span className="flex-1">{t.text}</span>
          <button onClick={() => setItems((x) => x.filter((i) => i.id !== t.id))} className="text-ink-soft hover:text-ink" aria-label="Dismiss">✕</button>
        </div>
      ))}
    </div>
  );
}
