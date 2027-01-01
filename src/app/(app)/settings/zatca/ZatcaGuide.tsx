import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, Card } from "@/components/ui";

type Unit = { env: string; status: string; shop: string | null; commonName: string };

/**
 * Settings › ZATCA › Guide: how a shop connects to ZATCA — seller details, testing on Simulation, going live, checking
 * the status — with a checklist of where this business stands. Plain words for the shop owner (docs/36).
 */
export function ZatcaGuide({ sellerMissing, phase2, units }: { sellerMissing: string[]; phase2: boolean; units: Unit[] }) {
  const active = units.filter((u) => u.status === "active");
  const on = (env: string) => active.some((u) => u.env === env);
  const sandboxOnly = on("sandbox") && !on("simulation") && !on("production");
  const steps: { done: boolean; text: ReactNode }[] = [
    { done: sellerMissing.length === 0, text: <>Seller details filled in{sellerMissing.length ? <> — still needed: {sellerMissing.join(", ")}</> : null}</> },
    { done: phase2, text: "Phase 2 switched on" },
    { done: on("simulation") || on("production"), text: "A device set up on Simulation (to test)" },
    { done: on("production"), text: "A device set up on Production (live)" },
  ];
  const tab = (t: string, label: string) => <Link href={`/settings/zatca?tab=${t}`} className="font-medium text-brand underline">{label}</Link>;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-[1fr_320px]">
      <div className="flex flex-col gap-3 text-[13px] leading-relaxed">
        {sandboxOnly && (
          <div className="rounded-md border-l-[3px] border-stop bg-stop-soft px-3 py-2">
            <b>Your device is on the Developer sandbox.</b> That portal gives every device the same sample certificate, made out to a test VAT
            number, so your bills are rejected (&ldquo;certificate-permissions: User only allowed to use the vat number that exists in the
            authentication certificate&rdquo;). Set the device up again on <b>Simulation</b> — step 2 below.
          </div>
        )}

        <Section n={1} title="Before you start">
          <ul className="ml-4 list-disc">
            <li>The business&apos;s <b>VAT number</b> (15 digits, starts and ends with 3) in Settings › Business.</li>
            <li>The <b>CR number</b> and the <b>national address</b> (4-digit building number, 5-digit postal code) in {tab("seller", "Seller details")}. A shop with a different address gets its own under {tab("devices", "Devices & setup")} › Shop addresses.</li>
            <li>A login to ZATCA&apos;s <b>Fatoora portal</b> (fatoora.zatca.gov.sa) for this VAT number — the owner or whoever handles the business&apos;s ZATCA account.</li>
            <li>Switch on <b>Phase 2</b> in {tab("seller", "Seller details")}. Until a device is set up, bills still get the Phase 1 QR code only.</li>
          </ul>
        </Section>

        <Section n={2} title="Test on Simulation">
          <p>Simulation is ZATCA&apos;s test portal for your own business: the certificate is made out to your VAT number, but nothing counts for tax.</p>
          <ol className="ml-4 mt-1 list-decimal">
            <li>In the Fatoora portal open the <b>Simulation</b> portal and choose <i>Onboard new solution unit / device</i>. Ask for <b>one</b> OTP (6 digits, valid 1 hour).</li>
            <li>Here, in {tab("devices", "Devices & setup")}: pick the shop (or the whole business), <b>Environment: Simulation</b>, type the OTP and press <b>Set up with ZATCA</b>. The app makes the key, gets the certificate and passes ZATCA&apos;s compliance invoices for you.</li>
            <li>Make a few real-looking bills: a cash sale (B2C), a sale to a customer with a VAT number and national address (B2B), and a return.</li>
            <li>Open {tab("bills", "Bills")}: each should be <Badge tone="blue">Accepted</Badge> or <Badge tone="amber">Accepted · warning</Badge>. Open a <Badge tone="red">Rejected</Badge> one to see ZATCA&apos;s reason, fix it, then press <b>Fix and sign again</b>.</li>
          </ol>
          <p className="mt-1 text-ink-soft">The <b>Developer sandbox</b> option is for software developers only (OTP 123345): its sample certificate is not yours, so your bills fail there.</p>
        </Section>

        <Section n={3} title="Go live (Production)">
          <ol className="ml-4 list-decimal">
            <li>In the live Fatoora portal choose <i>Onboard new solution unit / device</i> and get an OTP.</li>
            <li>In {tab("devices", "Devices & setup")} pick the same shop, <b>Environment: Production</b>, type the OTP and press <b>Set up again</b>. The test device is retired; new bills are signed live from counter 1.</li>
            <li>Bills signed on the test device are not valid tax invoices. {tab("devices", "Devices & setup")} shows how many and offers to sign them again on Production.</li>
          </ol>
        </Section>

        <Section n={4} title="Check that it's working">
          <ul className="ml-4 list-disc">
            <li>{tab("monitor", "Monitor")} — alerts first (rejected bills, B2B not cleared, devices down, certificates running out), then each device&apos;s last good send and the send queue.</li>
            <li>{tab("bills", "Bills")} — every signed bill and what ZATCA said:
              <dl className="mt-1 grid grid-cols-[150px_1fr] gap-x-3 gap-y-0.5 text-[12.5px]">
                <dt>Waiting</dt><dd>Signed, not sent yet — goes out on the send schedule. A B2C bill must reach ZATCA within 24 hours.</dd>
                <dt>Awaiting clearance</dt><dd>A B2B bill ZATCA hasn&apos;t cleared yet — don&apos;t hand it to the buyer.</dd>
                <dt>Accepted</dt><dd>Reported (B2C) or cleared (B2B). Done.</dd>
                <dt>Accepted · warning</dt><dd>Valid, but ZATCA wants something fixed on future bills.</dd>
                <dt>Rejected</dt><dd>Not a valid tax invoice. Fix the cause, then Fix and sign again — no credit note needed.</dd>
                <dt>Not signed</dt><dd>A bill made after a device was set up that wasn&apos;t signed. Open it to sign it.</dd>
              </dl>
            </li>
            <li>Each bill&apos;s panel has the XML that was sent, and the cleared XML for B2B, to show ZATCA or an auditor. Bills › <b>Download XML archive</b> gives a period as a ZIP.</li>
            <li>From outside the app: an AI assistant connected to Quikpair can read the same status (devices, bill counts, what needs action, and each bill&apos;s ZATCA reply) for anyone with the <b>ZATCA: see devices and each bill&apos;s ZATCA status</b> permission.</li>
            <li>Certificates run for a few years; renew one with <b>Renew certificate</b> in {tab("devices", "Devices & setup")} (a new OTP from the portal&apos;s <i>Renew CSID</i>). The counter and chain carry on.</li>
          </ul>
        </Section>

        <Section n={5} title="Common problems">
          <dl className="grid grid-cols-[180px_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            <dt>OTP invalid or expired</dt><dd>Get a new one; it lasts 1 hour and must come from the same portal as the environment you chose (Simulation or live).</dd>
            <dt>certificate-permissions</dt><dd>The certificate is for another VAT number — usually a Developer sandbox device. Set up on Simulation or Production.</dd>
            <dt>Buyer address / VAT errors</dt><dd>On B2B bills the customer needs a VAT number and national address: Edit customer from the bill&apos;s panel.</dd>
            <dt>Device down</dt><dd>ZATCA couldn&apos;t be reached. Bills wait and are sent again automatically; the Monitor shows since when.</dd>
          </dl>
        </Section>
      </div>

      <Card className="flex flex-col gap-2 text-[13px]">
        <h2 className="font-bold">Where you are</h2>
        {steps.map((s, i) => (
          <div key={i} className="flex items-start gap-2">
            <span className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] text-white ${s.done ? "bg-brand" : "bg-line"}`}>{s.done ? "✓" : ""}</span>
            <span className={s.done ? "" : "text-ink-soft"}>{s.text}</span>
          </div>
        ))}
        {active.length > 0 && (
          <div className="mt-1 border-t border-line-soft pt-2 text-[12px] text-ink-soft">
            {active.map((u, i) => <div key={i}>{u.shop ?? "Whole business"} · {u.commonName} · {u.env === "production" ? "Live" : u.env === "simulation" ? "Simulation" : "Developer sandbox"}</div>)}
          </div>
        )}
      </Card>
    </div>
  );
}

function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <Card>
      <h2 className="mb-1 font-bold">{n}. {title}</h2>
      {children}
    </Card>
  );
}
