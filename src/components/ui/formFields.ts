/**
 * Snapshot and refill a form's plain (uncontrolled) inputs by name, for editors that keep some fields only in the DOM
 * and still want to be minimised to the dock (useMinimisable). Controlled state is saved by the editor itself.
 */
export function readFields(form: HTMLFormElement | null, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!form) return out;
  const fd = new FormData(form);
  for (const n of names) { const v = fd.get(n); if (typeof v === "string") out[n] = v; }
  return out;
}

export function writeFields(form: HTMLFormElement | null, fields: Record<string, string> | undefined) {
  if (!form || !fields) return;
  for (const [n, v] of Object.entries(fields)) {
    const el = form.elements.namedItem(n);
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) el.value = v;
  }
}
