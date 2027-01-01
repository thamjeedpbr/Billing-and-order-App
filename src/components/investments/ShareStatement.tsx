"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useMessages } from "@/components/messages/MessageTemplates";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";
import { ensureInvestorLink } from "@/lib/services/investor-actions";
import { usePublicOrigin } from "@/components/phone/CountryContext";

/**
 * modules/investments.md Phase 5 — the investor's read-only investment statement link (`/iv/<token>`): copy it, send it
 * on WhatsApp, or rotate it so older links stop working. Needs `investments.statement.share`.
 */
export function ShareStatementButton({ id, name, mobile, token, businessName }: { id: number; name: string; mobile: string | null; token: string | null; businessName: string }) {
  const [pending, start] = useTransition(); const [t, setT] = useState(token); const router = useRouter();
  const [send, setSend] = useState<string | null>(null);
  const origin = usePublicOrigin(), { fill } = useMessages();
  const link = (tok: string) => `${origin}/iv/${tok}`;
  const get = (rotate = false) => new Promise<string>((res) => start(async () => {
    const r = await ensureInvestorLink({ id, rotate });
    if (!r.ok) { toast(r.error.message, "error"); return res(""); }
    setT(r.data.token); if (rotate) toast("New link made — older links no longer open"); router.refresh(); res(link(r.data.token));
  }));
  const url = async () => (t ? link(t) : await get());
  return (<>
    <Button type="button" variant="secondary" disabled={pending} onClick={async () => { const u = await url(); if (u) { await navigator.clipboard.writeText(u); toast("Statement link copied"); } }}>Copy statement link</Button>
    <Button type="button" variant="secondary" disabled={pending} onClick={async () => { const u = await url(); if (u) setSend(u); }}>WhatsApp</Button>
    {t && <Button type="button" variant="ghost" disabled={pending} onClick={() => void get(true)} title="Older links stop working">Rotate link</Button>}
    {send && <WhatsAppSendModal title={`Share investment statement — ${name}`} to={[{ label: "Mobile", value: mobile }]} message={fill("contact.investment", { customer: name, shop: businessName, link: send })} onClose={() => setSend(null)} />}
  </>);
}
