"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { roleFormAction } from "@/lib/services/roles";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { PermissionMatrix } from "./PermissionMatrix";
import { CORE_MODULES, type PermissionDef } from "@/lib/auth/permissions";
import { homeScreensFor, HOME_SCREEN_LABELS, type HomeScreen } from "@/lib/auth/landing-screens";

export function RoleForm({ id, initial, companyEditDays, defs, modules, ready }: { /** ready-made roles to start a new one from */ ready?: ReactNode; id: number | null; initial: { name: string; description: string | null; isDefaultForNewUsers: boolean; homeScreen: string; posUiMode: string | null; editDays?: number | null; permissions: string[] } | null; companyEditDays: number; defs: PermissionDef[]; modules: string[] }) {
  const [state, formAction, pending] = useActionState(roleFormAction.bind(null, id), null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(id ? "Role updated" : "Role created"); router.push("/settings/roles"); } }, [state, router, id]);
  const err = state && !state.ok ? state.error : null;
  const [home, setHome] = useState<HomeScreen>((initial?.homeScreen as HomeScreen | undefined) ?? "auto");
  const own = initial?.editDays ?? null;
  const [limit, setLimit] = useState(own == null ? "" : own === -1 ? "any" : "days");
  // the kitchen and repair screens only when their module is on
  const screens = homeScreensFor((m) => CORE_MODULES.has(m) || modules.includes(m), home);
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref="/settings/roles" title={id ? "Edit role" : "New role"} subtitle={id ? initial?.name : "Tick what people with this role may do"} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          {ready}
          <SideSection title="Role">
            <Field label="Name" required error={err?.fieldErrors?.name}><Input name="name" defaultValue={initial?.name ?? ""} autoFocus /></Field>
            <Field label="Description"><Textarea name="description" rows={3} defaultValue={initial?.description ?? ""} /></Field>
            <Checkbox name="isDefaultForNewUsers" label="Default role for new users" defaultChecked={initial?.isDefaultForNewUsers} />
          </SideSection>
          <SideSection title="Edit limit">
            <Field label="Edit bills and payments" hint="Billed sales, repair bills, received purchases and their payments. They also need the edit permissions below. Admin has no limit.">
              <Select name="editLimit" value={limit} onChange={(e) => setLimit(e.target.value)}>
                <option value="">Same as company ({companyEditDays > 0 ? `${companyEditDays} day${companyEditDays === 1 ? "" : "s"}` : "never"})</option>
                <option value="days">Own number of days</option>
                <option value="any">Any time</option>
              </Select>
            </Field>
            {limit === "days" && <Field label="Days after billing" hint="1 = within 24 hours. 0 = never." error={err?.fieldErrors?.editDays}><Input type="number" min={0} max={3650} step={1} name="editDays" required defaultValue={own != null && own >= 0 ? own : 1} /></Field>}
          </SideSection>
          <SideSection title="Start screen">
            <Field label="After sign-in, open" hint={HOME_SCREEN_LABELS[home].hint}>
              <Select name="homeScreen" value={home} onChange={(e) => setHome(e.target.value as HomeScreen)}>
                {screens.map((h) => <option key={h} value={h}>{HOME_SCREEN_LABELS[h].label}</option>)}
              </Select>
            </Field>
            {HOME_SCREEN_LABELS[home].perm && <p className="text-[11.5px] text-ink-soft">Tick <b>{HOME_SCREEN_LABELS[home].perm!.split("|").join(" or ")}</b> below too — without it they get the automatic screen.</p>}
            <Field label="POS screen" hint="Simple: big tiles, for touch and new staff. Once set, the switch on the POS is hidden.">
              <Select name="posUiMode" defaultValue={initial?.posUiMode ?? ""}>
                <option value="">Business default (switchable per device)</option>
                <option value="simple">Simple</option>
                <option value="classic">Classic</option>
              </Select>
            </Field>
            <p className="text-[11.5px] text-ink-soft">A user&apos;s own Start screen (Settings › Users) wins over the role&apos;s.</p>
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
