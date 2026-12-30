"use client";
import { keepFields } from "@/lib/keep-form";
import { Fragment, useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import type { FieldDef } from "@/lib/crud/simple";
import type { FormState } from "@/lib/crud/actions";

type Resolved = Omit<FieldDef, "options"> & { options?: Array<{ value: string; label: string }> };

export function SimpleForm({ action, fields, initial, path }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  fields: Resolved[]; initial: Record<string, unknown> | null; path: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast("Saved"); router.push(path); } }, [state, router, path]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const val = (n: string) => { const v = initial?.[n]; return v === null || v === undefined ? "" : String(v); };
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="flex flex-col gap-2.5" autoFocus>
      {err && err.code !== "VALIDATION" && <Alert>{err.message}</Alert>}
      {fields.map((f, i) => (<Fragment key={f.name}>
        {f.section && <div className="mt-2 border-t border-line-soft pt-3"><div className="text-[14px] font-semibold text-ink">{f.section.title}</div>{f.section.hint && <p className="mt-0.5 text-[12.5px] text-ink-soft">{f.section.hint}</p>}</div>}
        {f.type === "checkbox" ? (
          <Checkbox name={f.name} label={f.label} defaultChecked={Boolean(initial?.[f.name])} />
        ) : (
          <Field label={f.label} required={f.required} hint={f.hint} error={err?.fieldErrors?.[f.name]}>
            {f.type === "textarea" ? <Textarea name={f.name} defaultValue={val(f.name)} rows={3} autoFocus={i === 0} />
              : f.type === "select" ? (
                <Select name={f.name} defaultValue={val(f.name)} required={f.required} autoFocus={i === 0}>
                  <option value="">—</option>
                  {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>)
              : <Input name={f.name} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} step={f.step ?? (f.type === "number" ? "any" : undefined)} defaultValue={val(f.name)} required={f.required} placeholder={f.placeholder} inputMode={f.type === "number" ? "decimal" : undefined} autoFocus={i === 0} />}
          </Field>
        )}
      </Fragment>))}
      {/* pinned to the bottom of the side panel while the fields scroll */}
      <div className="sticky -bottom-4 -mx-5 mt-1 flex gap-1.5 border-t border-line-soft bg-white px-5 py-3">
        <Button type="submit" disabled={pending} hotkey="Ctrl+S">{pending ? "Saving…" : "Save"}</Button>
        <LinkButton href={path} variant="secondary" hotkey="Esc">Cancel</LinkButton>
      </div>
    </form>
  );
}
