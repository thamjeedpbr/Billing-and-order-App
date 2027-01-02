import { fixablePayments } from "@/lib/services/payment-correct";
import Link from "next/link";
import { notFound } from "next/navigation";
import { can, requireSession } from "@/lib/auth/session";
import { billEditState, brandCatalog, getJob, repairScope } from "@/lib/services/repair";
import { repairPayOptions } from "@/lib/services/repair-options";
import { chipsFor, repairSettings, isOpenStatus, statusLabels } from "@/lib/services/repair-settings";
import { autoRepairPrompts } from "@/lib/services/whatsapp-settings";
import { listAttachments } from "@/lib/services/attachments";
import { publicShop } from "@/lib/services/public-docs";
import { getDb } from "@/lib/db/client";
import { Attachments } from "@/components/shared/Attachments";
import { SignaturesCard } from "@/components/shared/Signature";
import { latestSignatures } from "@/lib/signatures";
import { Badge, Card, RecordHeader } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { RepairStatusPill, deviceName } from "@/components/repairs/status";
import { JobActions, JobLines, MoneyPanel, JobExtras } from "@/components/repairs/JobView";
import { BatchPanel } from "@/components/repairs/BatchPanel";
import { WarrantyBox } from "@/components/repairs/JobWarranty";
import { OldPartsCard } from "@/components/repairs/PartReturns";
import { PointsTag } from "@/components/loyalty/PointsTag";
import { PhoneText } from "@/components/phone/PhoneText";
import { FeedbackSlot } from "@/components/feedback/FeedbackSlot";
import { QcCard } from "@/components/repairs/QcCard";
import { PRIORITY_LABEL, qcDone } from "@/lib/services/repair-settings";
import { VideoSlot } from "@/components/video/VideoSlot";
import { displayTimeZone } from "@/lib/format";
import { jobTimes, jobPartRequests } from "@/lib/services/repair-extras";
import { repairUsers } from "@/lib/services/repair";
import { TimeLogCard, PartsToOrderCard, PickupCard } from "@/components/repairs/JobExtrasCards";
import { billOwner } from "@/lib/services/reviews";
import { issueNames } from "@/lib/services/repair-prices";
import { transferBranches } from "@/lib/services/repair-transfer";
import { itemFacts } from "@/lib/services/repair-items";
import { companyLinkOrigin } from "@/lib/company-origin";

/** One repair job (modules/repair.md §2): header, next moves, parts & labour, money, timeline. */
const when = (v: string | Date | null) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }) : "—");

export default async function RepairJobPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (repairScope(session) === "none") notFound();
  const { id } = await params;
  const v = await getJob(session, Number(id));
  if (!v) notFound();
  const { job } = v;
  const db = await getDb();
  const [catalog, pay, photos, shop, times, parts, staff, issues, branches, billEditable, billAt] = await Promise.all([
    brandCatalog(session), repairPayOptions(session, job.locationId),
    getDb().then((db) => listAttachments(db, session.business!.id, "repair_job", job.id)),
    publicShop(session.business!.id, { locationId: job.locationId }),
    jobTimes(db, session, job.id),
    jobPartRequests(db, session, job.id),
    repairUsers(session),
    issueNames(db as never, session.business!.id),
    transferBranches(session),
    billEditState(session, job),
    v.bill?.status === "final" ? billOwner(db.$client, session.business!.id, v.bill.id) : null, // made on another PC (docs/18 §7g): only that PC changes it
  ]);
  const billEdit = billEditable.can && billAt ? { can: false, why: `Made on another PC (${billAt}), so it is changed there.` } : billEditable;
  const fixes = v.bill?.status === "final" && !billAt ? Object.fromEntries(await fixablePayments(db, session, v.bill.id, "sale")) : {}; // Fix payment, per payment
  const settings = { ...repairSettings(session.business!.settings), issues };
  const L = statusLabels(settings);
  const msg = { origin: await companyLinkOrigin(session.business!.id), templates: settings.messages, labels: L, shop: shop?.name ?? session.business!.name, shopPhone: shop?.mobile ?? "", sym: session.business!.currencySymbol, auto: autoRepairPrompts(session.business!.settings),
    batchDevices: v.batch.length ? [job, ...v.batch].map((b) => `${deviceName(b)} (${b.jobNo})`) : undefined };
  const sym = session.business!.currencySymbol;
  const open = isOpenStatus(job.status);
  const lists = chipsFor(settings, job.deviceType), item = lists.type;
  const overdue = open && job.status !== "ready" && job.promisedAt && new Date(job.promisedAt) < new Date();
  const productWarranty = v.serial?.status === "sold" && v.serial.warrantyUntil ? v.serial.warrantyUntil : null;
  const perms = {
    changeStatus: can(session, "repair.change_status"), assign: can(session, "repair.assign_technician"), addParts: can(session, "repair.add_parts"), removeParts: can(session, "repair.remove_parts"),
    editPrice: can(session, "repair.edit_price"), viewCost: can(session, "repair.view_part_cost"), viewLock: can(session, "repair.view_lock"), approve: can(session, "repair.approve_estimate"),
    deliver: can(session, "repair.deliver"), cancel: can(session, "repair.cancel"), reopen: can(session, "repair.reopen"), print: can(session, "repair.print"), share: can(session, "repair.share"),
    advance: can(session, "repair.create"), credit: can(session, "sale.credit_sale"), update: can(session, "repair.update"), delete: can(session, "repair.delete"),
    discount: can(session, "repair.discount"), backdate: can(session, "repair.backdate"), editWarranty: can(session, "repair.edit_warranty"), refund: can(session, "payment.refund"), collect: can(session, "sale.add_payment"),
    editBill: billEdit.can,
    photo: ["repair.create", "repair.update", "repair.change_status"].some((k) => can(session, k)),
    addProduct: can(session, "product.create"), // a part's barcode no item has: Scan to add (modules/products.md)
  };
  const canPhoto = perms.photo;
  const warranty = { days: settings.warrantyDays, terms: settings.warrantyTerms };
  return (
    <div className="flex flex-col gap-3">
      <RecordHeader backHref="/repairs" title={<>{job.jobNo} · {deviceName(job)}</>} code={job.batchNo && job.batchNo !== job.jobNo ? `batch ${job.batchNo}` : undefined}
        meta={v.locationName}
        pills={<>
          <RepairStatusPill status={job.status} labels={L} />
          {job.status === "delivered" && !job.isInternal && <FeedbackSlot session={session} source="repair" sourceId={job.id} mobile={v.customer?.mobile} customer={v.customer?.name} />}
          {job.priority !== "normal" && <Badge tone={job.priority === "express" ? "red" : "amber"}>{PRIORITY_LABEL[job.priority]}</Badge>}
          {overdue && <Badge tone="red">Past promised time</Badge>}
          {settings.qc.on && qcDone(settings, job.qc) && <Badge tone="blue">QC passed</Badge>}
          {job.isInternal && <Badge tone="neutral">Refurbish</Badge>}
          {job.isWarranty && <Badge tone="blue">Warranty job</Badge>}
          {job.intakeWarranty && <Badge tone="blue">Under warranty{job.intakeWarrantyUntil ? ` till ${job.intakeWarrantyUntil}` : ""}</Badge>}
          {productWarranty && <Badge tone={productWarranty >= new Date().toISOString().slice(0, 10) ? "blue" : "neutral"}>Product warranty till {productWarranty}</Badge>}
        </>}
        actions={<JobActions v={v} perms={perms} sym={sym} methods={pay.methods} accounts={pay.accounts} inspectionCharge={settings.inspectionCharge} msg={msg} problems={lists.problems} warranty={warranty} branches={branches}
          signDelivery={!job.isInternal && settings.signatureAtDelivery && !latestSignatures(photos).delivery} />}
      />
      {v.batch.length > 0 && (
        <nav aria-label={`Jobs in batch ${job.batchNo}`} className="flex items-center gap-1.5 overflow-x-auto text-[13px]">
          <span className="shrink-0 text-ink-soft">Batch {job.batchNo}</span>
          {[...v.batch, job].sort((a, b) => a.id - b.id).map((j) => j.id === job.id
            ? <span key={j.id} aria-current="page" className="shrink-0 rounded-md bg-accent px-2.5 py-1 font-medium text-white">{j.jobNo} · {j.model || j.brand || "Item"}</span>
            : <Link key={j.id} href={`/repairs/${j.id}`} className="shrink-0 rounded-md border border-line bg-white px-2.5 py-1 font-medium text-accent hover:bg-zebra">{j.jobNo} · {j.model || j.brand || "Item"}</Link>)}
        </nav>
      )}
      <div className="grid gap-3 lg:grid-cols-[1fr_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          <Card className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Fact k="Customer" v={v.customer ? <>{v.customer.name}{job.isInternal ? <div className="text-[12.5px] font-normal text-ink-soft">Own stock (refurbish)</div> : <div className="text-[12.5px] font-normal text-ink-soft">
              {v.customer.businessName && <div>{v.customer.businessName}</div>}
              {v.customer.mobile && <div><a href={`tel:${v.customer.mobile}`} title="Call customer" className="tabular-nums text-accent hover:underline"><PhoneText value={v.customer.mobile} /></a></div>}
              {v.customer.altMobile && <div>Alt: <a href={`tel:${v.customer.altMobile}`} title="Call customer" className="tabular-nums text-accent hover:underline"><PhoneText value={v.customer.altMobile} /></a></div>}
              {v.loyalty && <div><PointsTag points={v.loyalty.balance} min={v.loyalty.min} bare /></div>}
              {v.customer.address && <div className="line-clamp-2">{v.customer.address}</div>}
              {can(session, "contact.customer.update") && <Link href={`/contacts/${v.customer.id}/edit`} className="text-accent hover:underline">Edit customer</Link>}
            </div>}</> : "—"} />
            <Fact k={item.label} v={<>{item.key !== "phone" ? <span className="mr-1" aria-hidden>{item.icon}</span> : null}{deviceName(job)}{v.productName && v.productName !== job.model ? <div className="text-[12.5px] font-normal text-ink-soft">{v.productName}</div> : null}</>} />
            {itemFacts(item, job).map((f) => <Fact key={f.label} k={f.label} v={f.code ? <span className="break-all font-mono">{f.value}</span> : f.value} />)}
            {settings.refLabel && job.refNo && <Fact k={settings.refLabel} v={<span className="break-all font-mono">{job.refNo}</span>} />}
            <Fact k="Promised" v={<span className={overdue ? "text-stop" : ""}>{when(job.promisedAt)}{overdue ? " · overdue" : ""}</span>} />
            <Fact k="Technician" v={v.technicianName ?? "Nobody yet"} />
            <Fact k="Received" v={<>{when(job.createdAt)}<div className="text-[12.5px] font-normal text-ink-soft">by {v.createdByName ?? "—"}</div></>} />
            {job.deliveredAt && <Fact k="Delivered" v={<>{when(job.deliveredAt)}<div className="text-[12.5px] font-normal text-ink-soft">by {v.deliveredByName ?? "—"}</div></>} />}
            {job.warrantyUntil && <Fact k="Repair warranty till" v={job.warrantyUntil} />}
            {job.isResolved != null && <Fact k="Issue" v={job.isResolved ? "Resolved" : <span className="text-stop">Not resolved — follow up</span>} />}
            {job.cancelReason && <Fact k="Reason" v={job.cancelReason} />}
            {v.agentName && <Fact k="Brought in by" v={v.agentName} />}
            {job.intakeWarranty && <Fact k="Customer's warranty" v={<>{job.intakeWarrantyUntil ? `Till ${job.intakeWarrantyUntil}` : "Yes"}{job.intakeWarrantyNote ? <div className="text-[12.5px] font-normal text-ink-soft">{job.intakeWarrantyNote}</div> : null}</>} />}
            {!job.isInternal && <Fact k="WhatsApp updates" v={job.waUpdates ? "Yes" : <span className="text-ink-soft">No — the customer opted out</span>} />}
          </Card>
          <Card className="flex flex-col gap-2 text-[14px]">
            <div><span className="text-ink-soft">Problem: </span>{job.problems.join(", ") || "—"}{job.description ? <span> — {job.description}</span> : null}</div>
            {job.accessoriesIn.length > 0 && <div><span className="text-ink-soft">Handed in with: </span>{job.accessoriesIn.join(", ")}</div>}
            {job.missingItems.length > 0 && <div><span className="text-ink-soft">Not handed in: </span><b>{job.missingItems.join(", ")}</b></div>}
            {job.risks.length > 0 && <div><span className="text-ink-soft">Customer accepts: </span>{job.risks.join(", ")}</div>}
            {Object.keys(job.condition ?? {}).length > 0 && <div><span className="text-ink-soft">Condition: </span>{Object.entries(job.condition).filter(([, a]) => a != null).map(([q, a]) => `${q}: ${a ? "yes" : "no"}`).join(" · ")}</div>}
            {job.notes && <div className="whitespace-pre-line"><span className="text-ink-soft">Comment (staff only): </span>{job.notes}</div>}
            {(v.reopenedFrom || v.cameBackAs.length > 0) && (
              <div className="text-[13px] text-ink-soft">
                {v.reopenedFrom && <>Came back from <Link className="font-semibold text-accent hover:underline" href={`/repairs/${v.reopenedFrom.id}`}>{v.reopenedFrom.jobNo}</Link>. </>}
                {v.cameBackAs.length > 0 && <>Came back as {v.cameBackAs.map((j, i) => <span key={j.id}>{i > 0 && ", "}<Link className="font-semibold text-accent hover:underline" href={`/repairs/${j.id}`}>{j.jobNo}</Link></span>)}. </>}
              </div>
            )}
          </Card>
          <OldPartsCard v={v} canTake={perms.removeParts} />
          <JobLines v={v} perms={perms} sym={sym} />
          {!job.isInternal && <VideoSlot session={session} entity="repair_job" entityId={job.id} subject={`${job.jobNo} · ${deviceName(job)}`} defaultStage={job.status === "received" ? "intake" : job.status === "ready" ? "delivery" : "work"} />}
          {settings.qc.on && !job.isInternal && <QcCard jobId={job.id} items={lists.qc} qc={job.qc ?? {}} open={open} secondUser={settings.qc.secondUser} required={settings.qc.required}
            names={v.qcNames} me={session.user.id} canTick={can(session, "repair.qc") || can(session, "repair.change_status")} canSign={can(session, "repair.qc_sign_off")} />}
          <PartsToOrderCard jobId={job.id} open={open} canAsk={perms.addParts} parts={parts} />
          <TimeLogCard jobId={job.id} open={open} canLog={can(session, "repair.time_log")} times={times} />
          {!job.isInternal && <PickupCard jobId={job.id} canEdit={can(session, "repair.pickup_drop") || perms.update} pickup={job.pickup ?? {}} staff={staff} sym={sym} />}
          <Attachments entity="repair_job" entityId={job.id} initial={photos.filter((a) => a.kind !== "signature")} kinds={open ? ["before", "after", "photo"] : ["after", "photo"]} canEdit={canPhoto} title="Photos — before / after" />
          <Card>
            <h2 className="mb-2 text-[15px] font-semibold">Timeline</h2>
            <ol className="flex flex-col gap-2">
              {v.timeline.map((e) => (
                <li key={e.id} className="flex gap-3 text-[13.5px]">
                  <span className="w-36 shrink-0 text-ink-soft">{when(e.at)}</span>
                  <span className="min-w-0">
                    {e.kind === "event" && e.from !== e.to ? <b>{e.from ? `${L[e.from] ?? e.from} → ` : ""}{L[e.to ?? ""] ?? e.to}</b> : null}
                    {e.note ? <span>{e.kind === "event" && e.from !== e.to ? " — " : ""}{e.note}</span> : null}
                    {e.user ? <span className="text-ink-soft"> · {e.user}</span> : null}
                  </span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <div className="flex flex-col gap-3">
          <MoneyPanel fixes={fixes} v={v} perms={perms} sym={sym} methods={pay.methods} accounts={pay.accounts} />
          <WarrantyBox v={v} terms={settings.warrantyTerms} canEdit={perms.editWarranty} canPrint={perms.print} canClaim={perms.reopen} canBackdate={perms.backdate} labels={L} />
          <BatchPanel v={v} sym={sym} labels={L} settings={settings} catalog={catalog} methods={pay.methods} accounts={pay.accounts}
            perms={{ changeStatus: perms.changeStatus, deliver: perms.deliver, update: perms.update, create: perms.advance, credit: perms.credit, backdate: perms.backdate, editPrice: perms.editPrice }} warranty={warranty} />
          <JobExtras v={v} perms={perms} msg={msg} />
          {!job.isInternal && <SignaturesCard entity="repair_job" entityId={job.id} items={photos} moments={["intake", "delivery"]} canSign={canPhoto || perms.deliver} />}
          {v.bill?.status === "final" && <Card className="text-[13.5px]">Bill <Link href={`/sales/${v.bill.id}`} className="font-semibold text-accent hover:underline">{v.bill.docNo}</Link> · {fmt(v.money.total, sym)}{billEdit.why && <p className="mt-1 text-[12.5px] text-ink-soft">{billEdit.why}</p>}</Card>}
        </div>
      </div>
    </div>
  );
}

function Fact({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="min-w-0"><div className="text-[12px] text-ink-soft">{k}</div><div className="text-[14.5px] font-semibold">{v}</div></div>;
}
