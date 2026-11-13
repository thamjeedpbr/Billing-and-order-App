"use client";
import { useRef, useState, type PointerEvent } from "react";
import { Button, Choice, Input } from "@/components/ui";

/**
 * Chips with a typed value (problems, accessories, risks at intake). A typed value is picked on this job straight away;
 * the server adds it to Settings › Repair when the user may change the settings (repair.settings), so it is offered
 * next time — otherwise it stays on this job only.
 */
export function ChipPicker({ label, options, value, onChange, canLearn = false }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; canLearn?: boolean }) {
  const [typed, setTyped] = useState("");
  const all = [...options, ...value.filter((v) => !options.some((o) => o.toLowerCase() === v.toLowerCase()))];
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  const add = () => {
    const t = typed.trim().slice(0, 80);
    if (!t) return;
    const hit = all.find((o) => o.toLowerCase() === t.toLowerCase());
    if (hit) { if (!value.includes(hit)) onChange([...value, hit]); } else onChange([...value, t]);
    setTyped("");
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[13.5px] font-medium text-ink-soft">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {all.map((o) => <Choice key={o} on={value.includes(o)} onClick={() => toggle(o)}>{o}{!options.includes(o) && <span className="text-[11px] font-normal opacity-70">new</span>}</Choice>)}
        <span className="flex items-center gap-1">
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} placeholder="Type another" className="!h-[38px] !w-36" aria-label={`Add to ${label}`} />
          <Button type="button" variant="ghost" onClick={add} disabled={!typed.trim()}>Add</Button>
        </span>
      </div>
      {value.some((v) => !options.includes(v)) && <span className="text-[11.5px] text-ink-soft">{canLearn ? "New values are added to Settings › Repair when you save." : "New values stay on this job only."}</span>}
    </div>
  );
}

/**
 * 3×3 pattern lock: draw with a finger / mouse, or tap the dots in order. Kept as the same text as typed patterns
 * ("1-5-9-6", dots numbered 1–9 left to right, top to bottom), so old jobs still read the same.
 */
export function PatternLock({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const seq = value.split("-").map(Number).filter((n) => n >= 1 && n <= 9);
  const drawing = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  // moves come faster than renders: the latest sequence lives in a ref while drawing
  const cur = useRef<number[]>([]);
  const push = (n: number) => { if (!cur.current.includes(n)) { cur.current = [...cur.current, n]; onChange(cur.current.join("-")); } };
  const dotAt = (e: PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return null;
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    const col = Math.floor(x * 3), row = Math.floor(y * 3);
    if (col < 0 || col > 2 || row < 0 || row > 2) return null;
    // only near the dot's centre, so a diagonal stroke doesn't pick up its neighbours
    const cx = (col + 0.5) / 3, cy = (row + 0.5) / 3;
    return Math.hypot(x - cx, y - cy) < 0.16 ? row * 3 + col + 1 : null; // dots are 1/3 apart: 0.16 never reaches a neighbour
  };
  const pos = (n: number) => ({ x: (((n - 1) % 3) + 0.5) * 40, y: (Math.floor((n - 1) / 3) + 0.5) * 40 });
  return (
    <div className="flex items-center gap-3">
      <div ref={box} className="relative h-[120px] w-[120px] touch-none select-none rounded-lg border border-line bg-white"
        onPointerDown={(e) => { drawing.current = true; cur.current = seq; box.current?.setPointerCapture?.(e.pointerId); const n = dotAt(e); if (n) push(n); }}
        onPointerMove={(e) => { if (!drawing.current) return; const n = dotAt(e); if (n) push(n); }}
        onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }}
        role="group" aria-label="Pattern lock — dots 1 to 9">
        <svg viewBox="0 0 120 120" className="absolute inset-0 h-full w-full">
          {seq.length > 1 && <polyline points={seq.map((n) => `${pos(n).x},${pos(n).y}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="3" className="text-accent" strokeLinejoin="round" strokeLinecap="round" />}
          {Array.from({ length: 9 }, (_, i) => i + 1).map((n) => {
            const p = pos(n); const k = seq.indexOf(n);
            return <g key={n}>
              <circle cx={p.x} cy={p.y} r={k >= 0 ? 8 : 5} className={k >= 0 ? "fill-accent" : "fill-line"} />
              {k >= 0 && <text x={p.x} y={p.y + 3.5} textAnchor="middle" fontSize="9" className="fill-white font-semibold">{k + 1}</text>}
            </g>;
          })}
        </svg>
      </div>
      <div className="flex flex-col gap-1 text-[13px]">
        <span className="font-mono font-semibold">{seq.length ? seq.join("-") : "Draw the pattern"}</span>
        <span className="text-[12px] text-ink-soft">Draw, or tap the dots in order{seq.length ? " — Clear to start again" : ""}</span>
        {seq.length > 0 && <Button type="button" variant="ghost" className="!h-7 self-start" onClick={() => { cur.current = []; onChange(""); }}>Clear</Button>}
      </div>
    </div>
  );
}
