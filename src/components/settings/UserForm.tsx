"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { userFormAction } from "@/lib/services/users";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Select } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { PermissionMatrix } from "./PermissionMatrix";
import { branchAccessOf, type BranchAccess } from "@/lib/auth/branch-access";
import { CORE_MODULES, type PermissionDef } from "@/lib/auth/permissions";
import { homeScreensFor, HOME_SCREEN_LABELS, opensHome, resolveStart, type HomeScreen } from "@/lib/auth/landing-screens";
import { PhoneInput } from "@/components/phone/PhoneInput";

type Opt = { id: number; name: string };
export type UserInitial = Record<string, unknown> & { roleIds: number[]; locationIds: number[]; overrides: Array<{ key: string; effect: string }> };

export function UserForm({ id, initial, roles, locations, stations = [], rolePerms, defs, modules, isSelf, pinField = false, backHref = "/settings/users", afterCreate }: {
  id: number | null; initial: UserInitial | null; roles: Array<Opt & { isSystem: boolean; isDefaultForNewUsers: boolean; homeScreen: string; posUiMode: string | null }>; locations: Opt[];
  /** Kitchen stations, for a kitchen display user's own screen. */
  stations?: Array<Opt & { locationId: number }>;
  rolePerms: Record<number, string[]>; defs: PermissionDef[]; modules: string[]; isSelf: boolean;
  /** Desktop app: the offline sign-in PIN (docs/18 §8). */
  pinField?: boolean;
  /** where Save / Cancel go back to (the HR staff list when the module is on) */
  backHref?: string;
  /** where a new person's page is, `{id}` replaced (HR opens their staff page to fill in the profile) */
  afterCreate?: string;
}) {
  const [state, formAction, pending] = useActionState(userFormAction.bind(null, id), null);
  const router = useRouter();
  // docs/32 §1: a staff member who never signs in needs only a name; roles and the rest only matter with a sign-in
  const [login, setLogin] = useState(initial ? Boolean(initial.allowLogin) : true);
  const hadLogin = Boolean(initial?.authUserId);
  useEffect(() => { if (state?.ok) { toast(id ? "Staff member saved" : login ? "Staff member added — they can sign in now" : "Staff member added"); router.push(!id && afterCreate ? afterCreate.replace("{id}", String(state.data.id)) : backHref); } }, [state, router, id, login, backHref, afterCreate]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const v = (k: string) => (initial?.[k] == null ? "" : String(initial[k]));
  const b = (k: string, d = false) => (initial ? Boolean(initial[k]) : d);
  const [roleIds, setRoleIds] = useState<number[]>(initial?.roleIds ?? roles.filter((r) => r.isDefaultForNewUsers).map((r) => r.id));
  const [showOverrides, setShowOverrides] = useState((initial?.overrides.length ?? 0) > 0);
  const [showPw, setShowPw] = useState(!id || !initial?.authUserId);
  const inherited = useMemo(() => { const s = new Set<string>(); roleIds.forEach((r) => (roles.find((x) => x.id === r)?.isSystem ? defs.forEach((d) => s.add(d.key)) : rolePerms[r]?.forEach((k) => s.add(k)))); return s; }, [roleIds, roles, rolePerms, defs]);
  // "" = as their role says (Settings › Roles); what that comes to with the roles ticked now
  const [home, setHome] = useState<HomeScreen | "">((initial?.homeScreen as HomeScreen | null | undefined) ?? "");
  const fromRoles = resolveStart({ homeScreen: null, posUiMode: null }, roles.filter((r) => roleIds.includes(r.id)));
  const shown = home || fromRoles.homeScreen;
  const homePerm = HOME_SCREEN_LABELS[shown].perm;
  const screens = homeScreensFor((m) => CORE_MODULES.has(m) || modules.includes(m), home);
  const isAdmin = roles.some((r) => r.isSystem && roleIds.includes(r.id));
  const branch0 = branchAccessOf(initial?.overrides ?? []);
  const [branch, setBranch] = useState<BranchAccess>(branch0);
  const roleAll = inherited.has("location.access_all"), every = branch === "role" ? roleAll : branch === "all";
  const branchReports = branch === "role" ? inherited.has("location.overview") : branch !== "ticked";
  const overrideInit = Object.fromEntries((initial?.overrides ?? []).map((o) => [o.key, o.effect as "allow" | "deny"]));

  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref={backHref} title={id ? "Edit staff member" : "New staff member"} subtitle={id ? `${v("firstName")} ${v("lastName")}`.trim() : "Name and mobile; a sign-in with roles only if they use the app"} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <div className={login ? "contents" : "hidden"}>
          <SideSection title="Roles">
            {roles.map((r) => <Checkbox key={r.id} name="roleIds" value={r.id} label={r.name + (r.isSystem ? " (all permissions)" : "")} checked={roleIds.includes(r.id)} onChange={(e) => setRoleIds((x) => (e.target.checked ? [...x, r.id] : x.filter((i) => i !== r.id)))} />)}
            {!roles.length && <p className="text-[12px] text-ink-soft">No roles yet.</p>}
          </SideSection>
          </div>
          <SideSection title={login ? "Locations" : "Works at"}>
            {login && !isAdmin && (locations.length > 1 || branch0 !== "role") && (
              <Field label="Branches they can open" hint={`${every ? "Every branch, whatever is ticked" : "Only the locations ticked here"}${branchReports ? ", with Branch reports for them." : ". No Branch reports."}`}>
                <Select value={branch} onChange={(e) => setBranch(e.target.value as BranchAccess)} disabled={isSelf}>
                  <option value="role">Same as role ({roleAll ? "all branches" : "ticked locations"})</option>
                  <option value="all">Main branch user: all branches</option>
                  <option value="main">Main branch user: ticked locations</option>
                  <option value="ticked">Branch staff: ticked locations</option>
                </Select>
              </Field>
            )}
            {login && isAdmin && locations.length > 1 && <p className="text-[12px] text-ink-soft">An Admin sees every branch.</p>}
            {branch !== branch0 && !isAdmin && <input type="hidden" name="branchAccess" value={branch} />}
            {locations.map((l) => <Checkbox key={l.id} name="locationIds" value={l.id} label={l.name} defaultChecked={initial ? initial.locationIds.includes(l.id) : locations.length === 1} />)}
            <Field label="Default location"><Select name="defaultLocationId" defaultValue={v("defaultLocationId") || (locations.length === 1 ? String(locations[0]!.id) : "")}><option value="">—</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
          </SideSection>
          <div className={login ? "contents" : "hidden"}>
          <SideSection title="Start screen">
            <Field label="After sign-in, open" hint={HOME_SCREEN_LABELS[shown].hint}>
              <Select name="homeScreen" value={home} onChange={(e) => setHome(e.target.value as HomeScreen | "")}>
                <option value="">Same as role ({HOME_SCREEN_LABELS[fromRoles.homeScreen].label})</option>
                {screens.map((h) => <option key={h} value={h}>{HOME_SCREEN_LABELS[h].label}</option>)}
              </Select>
            </Field>
            {homePerm && !opensHome(shown, (k) => inherited.has(k)) && <p className="text-[11.5px] text-red-700">Their roles don&apos;t allow this screen ({homePerm.split("|").join(" or ")}) — they get the automatic one until a role or override allows it.</p>}
            <Field label="POS screen" hint="Simple: big tiles, for touch and new staff. Once set here or on the role, the switch on the POS is hidden.">
              <Select name="posUiMode" defaultValue={v("posUiMode")}>
                <option value="">Same as role ({fromRoles.posUiMode === "simple" ? "Simple" : fromRoles.posUiMode === "classic" ? "Classic" : "business default, switchable per device"})</option>
                <option value="simple">Simple</option>
                <option value="classic">Classic</option>
              </Select>
            </Field>
            {stations.length > 0 && (
              <Field label="Kitchen station" hint="The kitchen display this user opens">
                <Select name="defaultStationId" defaultValue={v("defaultStationId")}>
                  <option value="">First one at their location</option>
                  {stations.map((st) => <option key={st.id} value={st.id}>{st.name}{locations.length > 1 ? ` · ${locations.find((l) => l.id === st.locationId)?.name ?? ""}` : ""}</option>)}
                </Select>
              </Field>
            )}
          </SideSection>
          <SideSection title="Limits">
            <div className="grid grid-cols-2 gap-2"><Field label="Max discount %"><Input type="number" step="any" name="maxSalesDiscountPercent" defaultValue={v("maxSalesDiscountPercent")} /></Field><Field label="Max refund"><Input type="number" step="any" name="maxRefundAmount" defaultValue={v("maxRefundAmount")} /></Field></div>
          </SideSection>
          </div>
          <SideSection title="Commission">
            <Checkbox name="isCommissionAgent" label="Commission agent" defaultChecked={b("isCommissionAgent")} />
          </SideSection>
          <SideSection title="Status">
            <Checkbox name="isActive" label="Active" defaultChecked={b("isActive", true)} disabled={isSelf} />
            {isSelf && <p className="text-[11.5px] text-ink-soft">You cannot lock yourself out.</p>}
            {isSelf && <input type="hidden" name="isActive" value="on" />}
          </SideSection>
        </>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href={backHref} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : id ? "Save changes" : "Add staff member"}</Button></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="flex flex-col gap-3">
          <Card className="flex flex-col gap-3">
            <h2>Person</h2>
            <div className="grid grid-cols-2 gap-3">
              <Field label="First name" required error={err?.fieldErrors?.firstName}><Input name="firstName" defaultValue={v("firstName")} autoFocus /></Field>
              <Field label="Last name"><Input name="lastName" defaultValue={v("lastName")} /></Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Mobile" error={err?.fieldErrors?.mobile}><PhoneInput name="mobile" defaultValue={v("mobile")} /></Field>
              <Field label="Language"><Select buttons name="language" defaultValue={v("language") || "en"}><option value="en">English</option><option value="ml">Malayalam</option><option value="hi">Hindi</option></Select></Field>
            </div>
          </Card>
          <Card className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <h2>Sign-in</h2>
              <Checkbox name="allowLogin" label="Can sign in to the app" checked={login} onChange={(e) => setLogin(e.target.checked)} disabled={isSelf} />
              {isSelf && <input type="hidden" name="allowLogin" value="on" />}
            </div>
            {!login && <p className="text-[12px] text-ink-soft">{hadLogin ? "Their sign-in is switched off: they can't open the app. Their account, roles and history are kept — tick the box to let them back in." : "No sign-in: they don't use the app. They can still be paid, given advances, named on expenses and commissions, and kept in HR. Tick the box later to give them a sign-in."}</p>}
            <div className={login ? "flex flex-col gap-3" : "hidden"}>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Username" required hint="Shown on bills and reports" error={err?.fieldErrors?.username}><Input name="username" defaultValue={v("username")} autoCapitalize="none" /></Field>
              <Field label="Email (sign-in)" required error={err?.fieldErrors?.email}><Input name="email" type="email" defaultValue={v("email")} autoComplete="off" /></Field>
            </div>
            {showPw ? (
              <Field label={id && hadLogin ? "New password" : "Password"} required={!hadLogin} hint="Min 8 characters. Share it with the staff member; they can change it later." error={err?.fieldErrors?.password}><Input name="password" type="text" autoComplete="new-password" className="!w-72 font-mono" /></Field>
            ) : (
              <div><Button type="button" variant="secondary" onClick={() => setShowPw(true)}>Reset password…</Button></div>
            )}
            {pinField && <Field label={id && hadLogin ? "New PIN" : "PIN"} hint="4 to 8 digits — signs in with the username when the internet is down. Leave blank to keep it." error={err?.fieldErrors?.pin}><Input name="pin" type="password" inputMode="numeric" autoComplete="new-password" className="!w-40 font-mono" /></Field>}
            </div>
          </Card>
          <Card className={login ? "flex flex-col gap-2" : "hidden"}>
            <h2>Permission overrides</h2>
            <p className="text-[12px] text-ink-soft">Roles decide what this user can do. Overrides add (allow) or remove (deny) single permissions on top — use sparingly.</p>
            {showOverrides ? <PermissionMatrix defs={defs} mode="override" initial={overrideInit} inherited={inherited} modules={new Set(modules)} /> : <div><Button type="button" variant="secondary" onClick={() => setShowOverrides(true)}>Add overrides…</Button></div>}
          </Card>
        </div>
      </EditorLayout>
    </form>
  );
}
