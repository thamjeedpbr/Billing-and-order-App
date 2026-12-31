"use client";
import { useMemo, useState } from "react";
import type { PermissionDef } from "@/lib/auth/permissions";
import { moduleOfPermission } from "@/lib/modules/registry";

type Mode = "checkbox" | "override";
/** Paying online serves the QR menu too, without the Online store (see can() in lib/auth/session.ts). */
const PAY_KEYS = new Set(["ecommerce.payments", "ecommerce.refund"]);
/**
 * Grouped permission grid. mode="checkbox": role permissions (name="permissions").
 * mode="override": per-user tri-state (inherit / allow / deny) posted as override.<key>.
 */
export function PermissionMatrix({ defs, initial, mode = "checkbox", inherited, modules }: {
  defs: PermissionDef[]; initial: string[] | Record<string, "allow" | "deny">; mode?: Mode; inherited?: Set<string>; modules?: Set<string>;
}) {
  const groups = useMemo(() => {
    const m = new Map<string, PermissionDef[]>();
    defs.forEach((d) => { const g = d.key.split(".")[0]!; if (modules && !modules.has(moduleOfPermission(d.key)) && !(modules.has("qr_menu") && PAY_KEYS.has(d.key))) return; m.set(g, [...(m.get(g) ?? []), d]); });
    return [...m.entries()];
  }, [defs, modules]);
  const [checked, setChecked] = useState<Set<string>>(() => new Set(Array.isArray(initial) ? initial : []));
  const [ov, setOv] = useState<Record<string, "allow" | "deny" | "">>(() => (Array.isArray(initial) ? {} : { ...initial }));
  const [filter, setFilter] = useState("");
  const toggleGroup = (keys: string[], on: boolean) => setChecked((c) => { const n = new Set(c); keys.forEach((k) => (on ? n.add(k) : n.delete(k))); return n; });
  const f = filter.toLowerCase();
  const total = groups.reduce((n, [, d]) => n + d.length, 0);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-[12px] text-ink-soft">
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter permissions…" className="h-[28px] w-64 rounded-md border border-line px-2 text-[12.5px]" />
        {mode === "checkbox" && <><span className="ml-auto">{checked.size} / {total} selected</span><button type="button" className="text-brand hover:underline" onClick={() => toggleGroup(defs.map((d) => d.key), true)}>All</button><button type="button" className="text-brand hover:underline" onClick={() => toggleGroup(defs.map((d) => d.key), false)}>None</button></>}
        {mode === "override" && <span className="ml-auto">✓ = from roles · Allow adds · Deny wins over everything</span>}
      </div>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {groups.map(([g, list]) => {
          const vis = list.filter((d) => !f || d.key.includes(f) || d.label.toLowerCase().includes(f));
          if (!vis.length) return null;
          const keys = list.map((d) => d.key); const on = keys.filter((k) => checked.has(k)).length;
          const short = (d: PermissionDef) => { const pre = g.replace(/_/g, " ") + " "; return d.label.toLowerCase().startsWith(pre) ? d.label.slice(pre.length) : d.label; };
          return (
            <div key={g} className="rounded-md border border-line bg-white">
              <div className="flex items-center gap-2 border-b border-line bg-zebra px-2 py-1 text-[11.5px] font-bold uppercase tracking-wide text-ink-soft">
                {mode === "checkbox" && <input type="checkbox" checked={on === keys.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < keys.length; }} onChange={(e) => toggleGroup(keys, e.target.checked)} className="h-3.5 w-3.5 accent-brand" />}
                <span>{g.replace(/_/g, " ")}</span><span className="ml-auto font-normal normal-case">{mode === "checkbox" ? `${on}/${keys.length}` : keys.length}</span>
              </div>
              <ul className="max-h-64 overflow-auto py-1">
                {vis.map((d) => (
                  <li key={d.key} className="flex items-center gap-2 px-2 py-0.5 text-[12.5px] hover:bg-zebra">
                    {mode === "checkbox" ? (
                      <label className="flex flex-1 items-center gap-2"><input type="checkbox" name="permissions" value={d.key} checked={checked.has(d.key)} onChange={(e) => toggleGroup([d.key], e.target.checked)} className="h-3.5 w-3.5 accent-brand" /><span className="flex-1">{short(d)}</span></label>
                    ) : (
                      <>
                        <span className={`w-3 text-center ${inherited?.has(d.key) ? "text-accent" : "text-line"}`}>{inherited?.has(d.key) ? "✓" : "·"}</span>
                        <span className="flex-1">{short(d)}</span>
                        <select name={`override.${d.key}`} value={ov[d.key] ?? ""} onChange={(e) => setOv((o) => ({ ...o, [d.key]: e.target.value as "allow" | "deny" | "" }))} className={`h-6 rounded border border-line px-1 text-[11.5px] ${ov[d.key] === "deny" ? "bg-red-50 text-red-700" : ov[d.key] === "allow" ? "bg-brand-soft text-accent" : "text-ink-soft"}`}>
                          <option value="">inherit</option><option value="allow">allow</option><option value="deny">deny</option>
                        </select>
                      </>
                    )}
                    {d.dangerous && <span className="rounded bg-red-100 px-1 text-[10px] font-bold uppercase text-red-700" title="Dangerous">!</span>}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}
