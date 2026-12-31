import { notFound } from "next/navigation";
import { can, requirePermission } from "@/lib/auth/session";
import { brandCatalog, getJob } from "@/lib/services/repair";
import { repairFormOptions } from "@/lib/services/repair-options";
import { repairSettings, isOpenStatus } from "@/lib/services/repair-settings";
import { getDb } from "@/lib/db/client";
import { issueNames } from "@/lib/services/repair-prices";
import { EditJobForm } from "@/components/repairs/EditJobForm";

/** Edit an open job (modules/repair.md, repair.update): device, problem, customer, estimate, promised time, technician, lock. */
export default async function EditRepairJobPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePermission("repair.update");
  const { id } = await params;
  const v = await getJob(session, Number(id));
  if (!v) notFound();
  const { job } = v;
  if (!isOpenStatus(job.status)) notFound();
  const [opts, catalog, issues] = await Promise.all([repairFormOptions(session, { contactIds: job.isInternal ? [] : [job.contactId] }), brandCatalog(session), getDb().then((db) => issueNames(db as never, session.business!.id))]);
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  // datetime-local wants "YYYY-MM-DDTHH:mm" in the shop's time zone
  const local = job.promisedAt ? new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(job.promisedAt)).replace(" ", "T") : "";
  const customers = v.customer && !opts.customers.some((c) => c.id === v.customer!.id) && !job.isInternal
    ? [{ id: v.customer.id, name: v.customer.name, mobile: v.customer.mobile, due: "0", isDefault: false, creditLimit: null }, ...opts.customers]
    : opts.customers;
  return (
    <EditJobForm
      job={{
        id: job.id, jobNo: job.jobNo, contactId: job.contactId, isInternal: job.isInternal, imei: job.imei ?? "", imei2: job.imei2 ?? "", brand: job.brand ?? "", model: job.model ?? "", colour: job.colour ?? "", refNo: job.refNo ?? "",
        problems: job.problems, description: job.description ?? "", accessoriesIn: job.accessoriesIn, risks: job.risks, condition: job.condition ?? {}, deviceType: job.deviceType, itemDetails: job.itemDetails ?? {}, missingItems: job.missingItems, priority: job.priority,
        lockType: job.lockType as "none" | "pin" | "password" | "pattern", hasLock: job.hasLock, estimate: job.estimate != null ? String(Number(job.estimate)) : "", promisedAt: local,
        technicianId: job.technicianId, notes: job.notes ?? "", advanceTaken: Number(v.money.advanceTaken) > 0,
        waUpdates: job.waUpdates, intakeWarranty: job.intakeWarranty, intakeWarrantyNote: job.intakeWarrantyNote ?? "", intakeWarrantyUntil: job.intakeWarrantyUntil ?? "",
      }}
      customers={customers} users={opts.users} settings={{ ...repairSettings(session.business!.settings), issues }} sym={session.business!.currencySymbol}
      canAssign={can(session, "repair.assign_technician")} catalog={catalog}
    />
  );
}
