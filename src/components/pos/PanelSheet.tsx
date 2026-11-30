"use client";
import { useEffect } from "react";
import { useT } from "@/lib/i18n";

/**
 * The POS money and stock sheets (docs/mockups/pos-more-and-screens.html): a panel down the right of a tablet, a
 * near-full-height sheet from the bottom of a phone. One way out, top left: ✕ on the first step, ← on a later one
 * (`onBack`). Step pills show where you are; `footer` is the one big button, always at the bottom. Esc does what the
 * top-left button does.
 */
export function PanelSheet({ title, steps, step = 0, onClose, onBack, footer, children, wide = false, zIndex = "z-[160]" }: {
  title: string;
  /** e.g. ["Who", "Amount"]; `step` is the index of the one you are on */
  steps?: string[];
  step?: number;
  onClose: () => void;
  /** a later step: the top-left button goes back instead of closing */
  onBack?: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
  /** Buy stock: items and the list side by side */
  wide?: boolean;
  zIndex?: string;
}) {
  const t = useT();
  const out = onBack ?? onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      // an open country-code list or a modal over the sheet closes itself first
      if (e.key === "Escape" && !document.querySelector("[data-country-list], [data-modal-top]")) {
        e.stopPropagation();
        out();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [out]);
  return (
    <div
      className={`fixed inset-0 ${zIndex} flex justify-end bg-title/35 max-sm:items-end`}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        role="dialog" aria-modal="true" aria-label={title}
        className={`flex h-full w-full flex-col bg-white text-[15px] text-ink shadow-[-12px_0_32px_rgba(11,61,145,.18)] sm:animate-[slide-in_.16s_ease-out] ${wide ? "sm:max-w-[980px]" : "sm:max-w-[640px]"} max-sm:h-[96dvh] max-sm:rounded-t-[18px] max-sm:animate-[sheet-up_.18s_ease-out]`}
      >
        <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-4 max-sm:h-14 max-sm:px-3">
          <button type="button" onClick={out} aria-label={onBack ? t("Back") : t("Close")} className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] border border-line text-ink active:bg-zebra">
            {onBack ? (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            )}
          </button>
          <h2 className="min-w-0 flex-1 truncate text-[19px] font-semibold max-sm:text-[18px]">{title}</h2>
          {steps && steps.length > 1 && (
            <ol className="flex shrink-0 gap-1.5 text-[13px] font-semibold text-ink-soft max-sm:hidden">
              {steps.map((s, i) => (
                <li key={s} className={`rounded-full px-2.5 py-1 ${i === step ? "bg-brand-soft text-brand" : i < step ? "bg-zebra text-accent" : "bg-zebra"}`}>
                  {i < step ? `✓ ${s}` : `${i + 1} ${s}`}
                </li>
              ))}
            </ol>
          )}
          {steps && steps.length > 1 && <span className="shrink-0 text-[13px] font-semibold text-ink-soft sm:hidden">{step + 1}/{steps.length}</span>}
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 max-sm:px-3 [&>*]:shrink-0">{children}</div>
        {footer && <div className="shrink-0 border-t border-line bg-white px-4 py-3 max-sm:px-3 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>
  );
}

/** Two-way or three-way switch (Owes money | All customers, Supplier | Staff). */
export function Seg<T extends string>({ value, options, onChange }: { value: T; options: Array<{ v: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex shrink-0 gap-0.5 rounded-[10px] border border-line bg-zebra p-[3px]" role="tablist">
      {options.map((o) => (
        <button key={o.v} type="button" role="tab" aria-selected={value === o.v} onClick={() => onChange(o.v)}
          className={`h-9 rounded-[8px] px-3.5 text-[14px] font-semibold whitespace-nowrap ${value === o.v ? "bg-white text-brand shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-ink-soft"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The amount keypad shared by the money sheets: 1–9, 00, 0, ⌫, three across. */
export const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"] as const;
export function Keypad({ onKey, dot = false }: { onKey: (k: string) => void; dot?: boolean }) {
  const t = useT();
  const keys = dot ? ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"] : PAD_KEYS;
  return (
    <div className="grid grid-cols-3 gap-2">
      {keys.map((k) => (
        <button key={k} type="button" onClick={() => onKey(k)} aria-label={k === "⌫" ? t("Delete") : k}
          className="h-[52px] rounded-[10px] border border-line bg-white text-[22px] font-semibold tabular-nums active:bg-brand-soft max-sm:h-12">{k}</button>
      ))}
    </div>
  );
}

/** Way of paying: plain words, the picked one outlined in blue. */
export function MethodButtons<M extends { id: number; name: string }>({ methods, value, onChange, extra }: {
  methods: M[]; value: number | null; onChange: (id: number) => void; extra?: React.ReactNode;
}) {
  const t = useT();
  return (
    <div className="grid grid-cols-4 gap-2 max-sm:grid-cols-3">
      {methods.map((m) => (
        <button key={m.id} type="button" onClick={() => onChange(m.id)} aria-pressed={value === m.id}
          className={`h-12 truncate rounded-[10px] px-2 text-[16px] font-semibold ${value === m.id ? "border-2 border-brand bg-brand-soft text-brand" : "border border-line bg-white text-ink"}`}>
          {t(m.name)}
        </button>
      ))}
      {extra}
    </div>
  );
}

/** Initials in a blue circle, for a person row. */
export function Avatar({ name }: { name: string }) {
  const ini = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  return <span className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-full bg-brand-soft text-[14px] font-bold text-brand">{ini}</span>;
}
