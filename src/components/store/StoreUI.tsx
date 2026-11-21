"use client";
import { useRouter } from "next/navigation";
import { useCallback, useState, type ReactNode } from "react";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/validation/common";
import { fmt } from "@/components/documents/money";

/** docs/27 — small pieces shared by the Online store screens. */

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");

/** On / off switch (a real button, so it works from the keyboard). */
export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-5 w-[34px] shrink-0 items-center rounded-full transition-colors disabled:opacity-50", on ? "bg-accent" : "bg-[#C9D3E2]")}>
      <span className={cx("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-[left]", on ? "left-[16px]" : "left-0.5")} />
    </button>
  );
}

/** A square thumbnail, or a dashed "+" when there is no picture. */
export function Thumb({ url, size = 38, alt = "" }: { url: string | null; size?: number; alt?: string }) {
  const st = { width: size, height: size };
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img src={url} alt={alt} style={st} className="shrink-0 rounded-md border border-line-soft object-cover" />
    : <span style={st} className="grid shrink-0 place-items-center rounded-md border border-dashed border-line bg-zebra text-[13px] text-ink-soft">+</span>;
}

/** A grey help box under a field group. */
export function Note({ children }: { children: ReactNode }) { return <div className="rounded-md bg-zebra px-2.5 py-2 text-[12.5px] text-ink-soft">{children}</div>; }

/** Run an action: busy flag, a toast on failure (or success text), then refresh the server render. */
export function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<ActionResult<T>>, done?: string | ((d: T) => string | void)): Promise<ActionResult<T>> => {
    setBusy(true);
    try {
      const r = await fn();
      if (!r.ok) toast(r.error.message, "error");
      else {
        const msg = typeof done === "function" ? done(r.data) : done;
        if (msg) toast(msg);
        router.refresh();
      }
      return r;
    } finally { setBusy(false); }
  }, [router]);
  return { run, busy };
}

/** The first error of a field, from an action result. */
export const fieldError = (r: ActionResult<unknown> | null, field: string) => (r && !r.ok ? r.error.fieldErrors?.[field] : undefined);

/** The business's money format; "—" for nothing. */
export const showMoney = (sym: string, v: string | null | undefined) => (v == null || v === "" ? "—" : fmt(v, sym));
