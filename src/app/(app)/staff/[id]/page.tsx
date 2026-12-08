import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getStaff, hrOptions, ensureHrDefaults, today } from "@/lib/services/hrm";
import { expenseOptions } from "@/lib/services/expenses";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";
import { PapersPanel } from "@/components/hrm/PapersPanel";
import { PayPanel } from "@/components/hrm/PayPanel";
import { StaffDeductions } from "@/components/hrm/StaffDeductions";
import { staffDeductions } from "@/lib/services/deductions";
import { staffPay, payOptions } from "@/lib/services/payroll";
import { staffLeave, leaveOptions } from "@/lib/services/attendance";
import { StaffLeaveCard } from "@/components/hrm/Leave";
import { LeavingButton } from "@/components/hrm/Settlement";
import { ensureEosDefaults, listSettlements } from "@/lib/services/settlement";
import { AlertList, AddReminderButton } from "@/components/hrm/Reminders";
import { Attachments } from "@/components/shared/Attachments";
import { countryByCode } from "@/lib/countries";
import { isPlModule, plModulesOn, PL_MODULE_LABELS } from "@/lib/pl-modules";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { EMPLOYMENT_LABELS, STATUS_LABELS, STATUS_TONE } from "@/lib/hrm-labels";

/** docs/32 §11 — one staff member: alert strip, HR profile, papers, reminders, photo and files. */
export default async function StaffMemberPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("hrm.view");
  await ensureHrDefaults(session);
  const st = await getStaff(session, Number((await params).id));
  if (!st) notFound();
  const o = await hrOptions(session);
  const tz = session.business!.timeZone;
  const manage = can(session, "hrm.manage");
  const seePay = can(session, "hrm.pay_details");
  const fee = (manage || seePay) && can(session, "expense.create") && can(session, "expense.pay") ? await expenseOptions(session) : null;
  const markLeave = can(session, "hrm.attendance.manage");
  const settle = can(session, "hrm.payroll.create");
  if (settle) await ensureEosDefaults(session);
  const [[pay, payOpts, ded], leave, leaveOpts, settlements] = await Promise.all([
    seePay ? Promise.all([staffPay(session, st.user.id), payOptions(session), staffDeductions(session, st.user.id)]) : Promise.resolve([null, null, null] as const),
    staffLeave(session, st.user.id),
    markLeave ? leaveOptions(session) : Promise.resolve(null),
    settle ? listSettlements(session, { userId: st.user.id }) : Promise.resolve([]),
  ]);
  const openSettlement = settlements.find((x) => x.status !== "cancelled");
  const { user: u, profile: p } = st;
  const name = `${u.firstName} ${u.lastName ?? ""}`.trim();
  const row = (label: string, value: React.ReactNode) => value ? <div className="flex gap-3 py-1 text-[13px]"><dt className="w-36 shrink-0 text-ink-soft">{label}</dt><dd className="min-w-0">{value}</dd></div> : null;
  const d = (v: string | null | undefined) => (v ? fmtDate(v, tz) : null);
  const reminderRows = st.reminders.map((r) => ({ id: r.id, userId: r.userId, title: r.title, dueOn: r.dueOn, remindDays: r.remindDays, repeatMonths: r.repeatMonths, notes: r.notes }));
  const bank = p && [p.bankName, p.bankAccountName, p.bankAccountNo && `A/c ${p.bankAccountNo}`, p.bankIban && `IBAN ${p.bankIban}`, p.bankIfsc && `IFSC ${p.bankIfsc}`, p.bankRouting && `routing ${p.bankRouting}`].filter(Boolean).join(" · ");

  return (
    <div>
      <RecordHeader backHref="/staff" title={name} code={p?.employeeCode ?? undefined} meta={st.designation ?? undefined}
        pills={<>
          {p && <Badge tone={STATUS_TONE[p.status]}>{STATUS_LABELS[p.status]}</Badge>}
          {!u.isActive && <Badge tone="red">inactive</Badge>}
          {p && <Badge tone="neutral">{EMPLOYMENT_LABELS[p.employmentType]}</Badge>}
          {u.allowLogin ? <Badge tone="blue">signs in</Badge> : <Badge tone="neutral">no sign-in</Badge>}
        </>}
        actions={<>
          {manage && <LinkButton href={`/staff/${u.id}/edit`} variant="primary">{p ? "Edit HR profile" : "Add HR profile"}</LinkButton>}
          {can(session, "user.update") && <LinkButton href={`/settings/users/${u.id}?back=/staff/${u.id}`}>{u.allowLogin ? "Sign-in & roles" : "Name, mobile & sign-in"}</LinkButton>}
          {can(session, "account.view") && <LinkButton href={`/accounts/ledger?key=${encodeURIComponent(`staff:${u.id}`)}`}>Salary &amp; advances</LinkButton>}
          {openSettlement ? <LinkButton href={`/staff/settlements/${openSettlement.id}`}>Final settlement {openSettlement.no}</LinkButton>
            : settle && seePay && (!p || p.status === "active" || p.status === "on_leave") && <LeavingButton userId={u.id} name={name} today={today(session)} />}
        </>} />

      {st.alerts.length > 0 && (
        <div className={`mb-3 rounded-md border px-3 py-2 ${st.alerts.some((a) => a.severity === "expired") ? "border-red-200 bg-red-50" : "border-amber-200 bg-amber-50"}`}>
          <AlertList alerts={st.alerts} reminders={reminderRows} canManage={manage} showName={false} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          {!p && (
            <Card className="flex items-center justify-between gap-3">
              <p className="text-[13px] text-ink-soft">No HR profile yet — add their designation, joining date, type (permanent / temporary…) and emergency contact.</p>
              {manage && <LinkButton href={`/staff/${u.id}/edit`} variant="primary">Add HR profile</LinkButton>}
            </Card>
          )}
          {pay && payOpts && (
            <PayPanel userId={u.id} name={name} mobile={u.mobile} today={today(session)} sym={session.business!.currencySymbol} canEdit={seePay}
              history={pay.history.map((h) => ({ ...h, rate: String(h.rate) }))} items={pay.items} benefits={pay.benefits} advance={pay.advance}
              payslips={pay.payslips.map((x) => ({ ...x, gross: String(x.gross), net: String(x.net) }))}
              categories={payOpts.categories} benefitTypes={payOpts.benefitTypes.map((b) => ({ id: b.id, name: b.name, kind: b.kind, calc: b.calc, everyMonths: b.everyMonths, remindDays: b.remindDays }))}
              fee={fee && { categories: fee.categories, methods: fee.methods, accounts: fee.accounts, locations: fee.locations, defaultLocationId: p?.locationId ?? fee.defaultLocationId, sym: fee.sym }} />
          )}
          {ded && ded.rules.length > 0 && <StaffDeductions userId={u.id} name={name} data={ded} sym={session.business!.currencySymbol} canEdit={seePay} canSettings={can(session, "hrm.settings")} />}
          <PapersPanel userId={u.id} papers={st.documents.map((x) => ({ ...x, issuedOn: x.issuedOn, expiresOn: x.expiresOn }))} types={o.documentTypes} today={today(session)} canManage={manage}
            fee={fee && { categories: fee.categories, methods: fee.methods, accounts: fee.accounts, locations: fee.locations, defaultLocationId: p?.locationId ?? fee.defaultLocationId, sym: fee.sym }} />
          <Card className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2"><h2>Reminders</h2>{manage && <AddReminderButton staff={[]} fixedUserId={u.id} />}</div>
            <AlertList alerts={st.reminders.map((r) => {
              const left = Math.round((Date.parse(r.dueOn) - Date.parse(today(session))) / 86_400_000);
              return { kind: "reminder" as const, refId: r.id, userId: r.userId, name: null, title: r.title, detail: r.notes, dueOn: r.dueOn, daysLeft: left, severity: left < 0 ? "expired" as const : left <= r.remindDays ? "due" as const : "upcoming" as const };
            })} reminders={reminderRows} canManage={manage} showName={false} empty="No reminders — add one for a medical test, salary review, anything with a date." />
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <StaffLeaveCard userId={u.id} name={name} data={leave} opts={leaveOpts} canEdit={markLeave} today={today(session)} />
          <Card>
            {st.photo ? <a href={st.photo.url} target="_blank" rel="noreferrer"><img src={st.photo.url} alt={name} className="mb-2 h-40 w-40 rounded-lg object-cover" /></a> : null}
            <dl>
              {row("Mobile", u.mobile && <a href={`tel:${u.mobile}`} className="tabular-nums text-brand">{u.mobile}</a>)}
              {row("Department", st.department)}
              {row("Works at", st.location)}
              {plModulesOn(session.business?.enabledModules).length > 1 && row("Counts under", isPlModule(p?.plModule) && plModulesOn(session.business?.enabledModules).includes(p.plModule) ? PL_MODULE_LABELS[p.plModule] : "Whole business")}
              {row("Joined", d(p?.joinedOn))}
              {row("Probation ends", d(p?.probationEndsOn))}
              {row("Contract ends", d(p?.contractEndsOn))}
              {row("Left", p?.leftOn && `${d(p.leftOn)}${p.leavingReason ? ` — ${p.leavingReason}` : ""}`)}
              {row("Date of birth", d(p?.dateOfBirth))}
              {row("Nationality", p?.nationality && (countryByCode(p.nationality)?.name ?? p.nationality))}
              {row("Address", p?.address)}
              {row("Emergency", p?.emergencyName || p?.emergencyPhone ? <>{p?.emergencyName}{p?.emergencyPhone && <> · <a href={`tel:${p.emergencyPhone}`} className="tabular-nums text-brand">{p.emergencyPhone}</a></>}</> : null)}
              {row("Bank", bank)}
              {row("Sign-in", u.allowLogin ? `@${u.username}${u.lastLoginAt ? ` · last ${fmtDateTime(u.lastLoginAt, tz)}` : " · never signed in"}` : null)}
              {row("Notes", p?.notes)}
            </dl>
          </Card>
          <Attachments entity="staff" entityId={u.id} initial={[...(st.photo ? [st.photo] : []), ...st.files]} kinds={["photo", "document"]} canEdit={manage} title="Photo & files" />
        </div>
      </div>
    </div>
  );
}
