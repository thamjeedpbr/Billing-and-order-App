"use client";
import { useRef, useState } from "react";
import { duplicateSerials, isValidImei, parseSerialList } from "@/lib/serials";

/**
 * IMEI / serial scan box (docs/mockups/serials-and-shop-types.html §1). A scan (or typing + Enter) adds a chip; "Paste a
 * list" takes one per line or comma-separated. Sends the list as one hidden field (`name`), one serial per line — the
 * server splits it with `parseSerialList`. 15-digit numbers that fail the IMEI check digit show red but are not blocked
 * (some serials are 15 digits and not IMEIs); the server refuses repeats and serials already in stock.
 */
export function SerialEntry({ name, value, onChange, need }: { name: string; value: string[]; onChange: (v: string[]) => void; need: number }) {
  const [text, setText] = useState("");
  const [paste, setPaste] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const add = (raw: string) => {
    const got = parseSerialList(raw);
    if (got.length) onChange([...value, ...got]);
  };
  const dup = new Set(duplicateSerials(value));
  const bad = (s: string) => dup.has(s) || (/^\d{15}$/.test(s) && !isValidImei(s));
  const ok = value.length === need;
  return (
    <div className="flex min-w-[260px] flex-col gap-1">
      <input type="hidden" name={name} value={value.join("\n")} />
      {paste ? (
        <textarea autoFocus rows={3} className="rounded border border-line px-2 py-1 font-mono text-[12px]" placeholder="One IMEI per line" value={text}
          onChange={(e) => setText(e.target.value)} onBlur={() => { add(text); setText(""); setPaste(false); }} />
      ) : (
        <input ref={box} value={text} onChange={(e) => setText(e.target.value)} placeholder="Scan or type an IMEI, press Enter"
          className="h-[28px] rounded border border-line px-2 font-mono text-[12px] focus:border-brand focus:outline-none"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(text); setText(""); } }}
          onBlur={() => { if (text.trim()) { add(text); setText(""); } }} />
      )}
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((s, i) => (
            <span key={`${s}-${i}`} className={`inline-flex h-[22px] items-center gap-1 rounded-full border px-2 font-mono text-[11.5px] ${bad(s) ? "border-[#C62828] bg-[#FBEAEA] text-[#C62828]" : "border-line bg-white"}`}
              title={dup.has(s) ? "Scanned twice" : bad(s) ? "This IMEI's check digit is wrong — check the box label" : undefined}>
              {s}<button type="button" aria-label={`Remove ${s}`} className="text-ink-soft" onClick={() => { onChange(value.filter((_, j) => j !== i)); box.current?.focus(); }}>×</button>
            </span>
          ))}
        </div>
      )}
      <div className="flex justify-between text-[11.5px]">
        <span className={`font-semibold ${ok ? "text-accent" : "text-[#C62828]"}`}>{value.length} of {need} scanned</span>
        <button type="button" className="font-semibold text-accent" onClick={() => setPaste(true)}>Paste a list</button>
      </div>
    </div>
  );
}
