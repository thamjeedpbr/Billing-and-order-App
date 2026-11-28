"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { dock, newDockId } from "@/lib/dock";

/**
 * Lets an editor be minimised to the dock and restored from it.
 *
 *   const min = useMinimisable<State>({ title: "New invoice", icon: "invoice", subtitle: () => `${customer}, ${n} items`,
 *     getState: () => ({ lines, contactId, ... }), applyState: (s) => { setLines(s.lines); ... } });
 *   <EditorLayout onMinimise={min.minimise} ...>
 *
 * Minimising saves `getState()` into the dock and goes back to the previous page. Reopening from the dock navigates
 * to the editor's page with `?restore=<id>`; on mount the hook finds the item, calls `applyState` and clears the param.
 * `href` defaults to the current path; pass it when the editor's own URL carries a query (e.g. `?order=1`).
 */
export function useMinimisable<S>({ title, subtitle, icon, href, getState, applyState, off = false }: {
  title: string; subtitle?: () => string | undefined; icon: string; href?: string;
  /** the editor is not on its own page (a quick window minimises itself): ignore ?restore= */
  off?: boolean;
  getState: () => S; applyState: (s: S) => void;
}) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const restoreId = off ? null : sp.get("restore");
  const [id] = useState<string>(() => restoreId ?? newDockId());
  // `restored` is true when this mount came back from the dock (plays the "from dock" animation).
  const [restored] = useState(() => !!restoreId && dock.list().some((i) => i.id === restoreId));
  const apply = useRef(applyState);
  useEffect(() => { apply.current = applyState; });

  // Reopen from the dock: apply the saved state once, then drop the param so a reload starts clean.
  useEffect(() => {
    if (!restoreId) return;
    const item = dock.take(restoreId);
    if (item) apply.current(item.state as S);
    const q = new URLSearchParams(sp.toString()); q.delete("restore");
    router.replace(q.size ? `${path}?${q}` : path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoreId]);

  const minimise = useCallback((el?: HTMLElement | null) => {
    dock.put({ id, title, subtitle: subtitle?.(), icon, href: href ?? path, state: getState() });
    const go = () => { if (window.history.length > 1) router.back(); else router.push("/dashboard"); };
    if (el && !matchMedia("(prefers-reduced-motion: reduce)").matches) { el.classList.add("minimising"); setTimeout(go, 380); } else go();
  }, [id, title, subtitle, icon, href, path, getState, router]);

  return { minimise, restored, id };
}
