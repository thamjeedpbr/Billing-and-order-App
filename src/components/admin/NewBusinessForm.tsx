"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Checkbox, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { createBusinessAdmin } from "@/lib/services/platform";

/** Super admin › New business: business + first shop + owner login, optionally on a plan's trial. */
export function NewBusinessForm({ plans }: { plans: Array<{ id: number; name: string; trialDays: number }> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, string[]>>({});
  const [setup, setSetup] = useState<"cloud" | "offline" | "shared">("cloud");
  const save = async (fd: FormData) => {
    setBusy(true); setErr({});
    const r = await createBusinessAdmin({
      businessName: fd.get("businessName"), shopName: fd.get("shopName"), state: fd.get("state") || undefined, stateCode: fd.get("stateCode") || undefined,
      ownerName: fd.get("ownerName"), ownerEmail: fd.get("ownerEmail"), ownerPassword: fd.get("ownerPassword"),
      planId: fd.get("planId") || null, trial: fd.get("trial") === "on",
      dataSetup: setup, databaseUrl: fd.get("databaseUrl") || null, directUrl: fd.get("directUrl") || null, subdomain: fd.get("subdomain") || null,
    });
    setBusy(false);
    if (!r.ok) { setErr(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    toast("Business created — the owner can sign in now"); router.push(`/admin/businesses/${r.data.id}`);
  };
  return (
    <form action={save}>
      <Card className="grid max-w-[720px] grid-cols-2 gap-3">
        <Field label="Business name" required error={err.businessName}><Input name="businessName" required autoFocus /></Field>
        <Field label="First shop" required error={err.shopName}><Input name="shopName" required placeholder="e.g. Main counter" /></Field>
        <Field label="State"><Input name="state" defaultValue="Kerala" /></Field>
        <Field label="GST state code" error={err.stateCode}><Input name="stateCode" defaultValue="32" inputMode="numeric" /></Field>
        <Field label="Owner's name" required error={err.ownerName}><Input name="ownerName" required /></Field>
        <Field label="Owner's email (sign-in)" required error={err.ownerEmail}><Input name="ownerEmail" type="email" required /></Field>
        <Field label="Owner's password" required hint="At least 8 characters — share it with the owner" error={err.ownerPassword}><Input name="ownerPassword" type="text" required minLength={8} className="font-mono" autoComplete="new-password" /></Field>
        <Field label="Plan" hint="Optional — can be set later">
          <Select name="planId" defaultValue={plans[0]?.id ?? ""}><option value="">No plan yet</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.trialDays ? ` (${p.trialDays}-day trial)` : ""}</option>)}</Select>
        </Field>
        <div className="col-span-2"><Checkbox name="trial" label="Start on the plan's free trial" defaultChecked /></div>
        <div className="col-span-2 mt-2 border-t border-line pt-3">
          <div className="mb-2 text-[12.5px] font-semibold">Where the business&apos;s data is kept</div>
          <div className="grid gap-2 sm:grid-cols-3">
            {([["cloud", "Its own cloud database", "Paste a PostgreSQL address (Supabase or your own server). Website + desktop apps."], ["shared", "This server's main database", "No extra database — for a company on its own dedicated server, or a small one. Website + desktop apps."], ["offline", "Offline only (desktop)", "No cloud database — data stays on the shop's PCs. A cloud database can be added later."]] as const).map(([k, title, body]) => (
              <button key={k} type="button" onClick={() => setSetup(k)} className={`rounded-md border p-3 text-left ${setup === k ? "border-brand bg-brand-soft" : "border-line"}`}>
                <div className="text-[13px] font-semibold">{title}</div><div className="mt-0.5 text-[11.5px] text-ink-soft">{body}</div>
              </button>
            ))}
          </div>
        </div>
        {setup === "cloud" && <>
          <div className="col-span-2"><Field label="PostgreSQL address" required hint="postgres://user:password@host:5432/database — an empty database; it is checked before anything is created, and stored encrypted" error={err.databaseUrl}><Input name="databaseUrl" className="font-mono" autoComplete="off" spellCheck={false} /></Field></div>
          <div className="col-span-2"><Field label="Direct address (optional)" hint="Only if the address above goes through a pooler (e.g. Supabase port 6543) — used to create and update the tables" error={err.directUrl}><Input name="directUrl" className="font-mono" autoComplete="off" spellCheck={false} /></Field></div>
        </>}
        <Field label="Subdomain (optional)" hint=".quikpair.com — the business's own sign-in address" error={err.subdomain}><Input name="subdomain" placeholder="e.g. rahmanstores" autoCapitalize="none" /></Field>
        <div className="col-span-2 flex justify-end"><Button type="submit" disabled={busy}>{busy ? (setup === "cloud" ? "Checking and setting up the database…" : "Creating…") : "Create business"}</Button></div>
      </Card>
    </form>
  );
}
