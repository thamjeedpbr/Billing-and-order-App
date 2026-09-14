"use client";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { roleFormAction } from "@/lib/services/roles";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { PermissionMatrix } from "./PermissionMatrix";
import type { PermissionDef } from "@/lib/auth/permissions";

export function RoleForm({ id, initial, defs, modules }: { id: number | null; initial: { name: string; description: string | null; isDefaultForNewUsers: boolean; permissions: string[] } | null; defs: PermissionDef[]; modules: string[] }) {
  const [state, formAction, pending] = useActionState(roleFormAction.bind(null, id), null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(id ? "Role updated" : "Role created"); router.push("/settings/roles"); } }, [state, router, id]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  return (
    <form action={formAction} data-hotkey-form className="contents">
      <EditorLayout backHref="/settings/roles" title={id ? "Edit role" : "New role"} subtitle={id ? initial?.name : "Tick what people with this role may do"} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Role">
            <Field label="Name" required error={err?.fieldErrors?.name}><Input name="name" defaultValue={initial?.name ?? ""} autoFocus /></Field>
            <Field label="Description"><Textarea name="description" rows={3} defaultValue={initial?.description ?? ""} /></Field>
            <Checkbox name="isDefaultForNewUsers" label="Default role for new users" defaultChecked={initial?.isDefaultForNewUsers} />
          </SideSection>
          <SideSection title="Tips">
            <ul className="list-disc pl-4 text-[12px] text-ink-soft"><li>Permissions marked <b className="text-red-700">!</b> are dangerous (delete, cancel, refund).</li><li>Modules switched off in Business profile are hidden here.</li><li>Admin always has everything.</li></ul>
          </SideSection>
        </>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href="/settings/roles" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : id ? "Save changes" : "Create role"}</Button></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <Card><h2>Permissions</h2><PermissionMatrix defs={defs} initial={initial?.permissions ?? []} modules={new Set(modules)} /></Card>
      </EditorLayout>
    </form>
  );
}
