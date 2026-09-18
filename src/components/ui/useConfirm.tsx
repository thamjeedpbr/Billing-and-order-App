"use client";
import { useCallback, useRef, useState } from "react";
import { ConfirmDialog } from "./ConfirmDialog";

export type Ask = {
  title: string;
  message: string;
  /** The button that goes ahead — say what it does ("Cancel bill", "Bill on credit"), never "OK". */
  confirmLabel?: string;
  /** Red for anything that destroys or reverses; the default, because most confirms guard exactly that. */
  danger?: boolean;
};

/**
 * `ConfirmDialog` as a promise, so a guard reads the way `window.confirm` did:
 *
 *     if (!(await ask({ title: "…", message: "…" }))) return;
 *
 * The app used the native dialog in sixteen places. It works, but the browser offers "Prevent this page from creating
 * additional dialogs" after a few prompts — and once that is ticked every guard silently returns false and the button
 * just stops working, with no error. On a POS that bills on credit and voids payments that is not a risk worth
 * carrying, so the guards are the app's own modal: styled, keyboard-driven (Enter / Esc), focus-trapped, and it
 * cannot be suppressed.
 *
 * Render `confirmDialog` anywhere in the component; only one question is asked at a time.
 */
export function useConfirm() {
  const [ask_, setAsk] = useState<Ask | null>(null);
  // The resolver lives in a ref: it is set and called across renders, and must not trigger one itself.
  const resolve = useRef<((ok: boolean) => void) | null>(null);

  const ask = useCallback(
    (opts: Ask) =>
      new Promise<boolean>((res) => {
        // A second question while one is open would strand the first caller, so it is answered "no" first.
        resolve.current?.(false);
        resolve.current = res;
        setAsk(opts);
      }),
    [],
  );

  const settle = useCallback((ok: boolean) => {
    setAsk(null);
    const r = resolve.current;
    resolve.current = null;
    r?.(ok);
  }, []);

  const confirmDialog = ask_ ? (
    <ConfirmDialog
      open
      title={ask_.title}
      message={ask_.message}
      confirmLabel={ask_.confirmLabel ?? "Confirm"}
      danger={ask_.danger ?? true}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  ) : null;

  return { ask, confirmDialog };
}
