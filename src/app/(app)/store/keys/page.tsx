import { headers } from "next/headers";
import { Alert, PageHeader, SidePanel } from "@/components/ui";
import { listStoreKeys, storeKeyErrors } from "@/lib/services/store-keys";
import { AppError } from "@/lib/errors";
import { fmtDateTime } from "@/lib/format";
import { num, type SPRec } from "@/lib/list-params";
import type { Session } from "@/lib/auth/session";
import { MakeKeyButton, StoreKeysTable } from "@/components/store/StoreKeys";
import { Note } from "@/components/store/StoreUI";
import { storeGate } from "../gate";

export const dynamic = "force-dynamic";
const BASE = "/store/keys";

/** The refusal codes in words for the owner (the developer reads ERROR_CODES in the OpenAPI file). */
const SAY: Record<string, string> = {
  KEY_REVOKED: "Key revoked", ORIGIN_NOT_ALLOWED: "Web address not allowed", MODULE_OFF: "Online store module off", STORE_OFFLINE: "Store switched off",
  STORE_UNAVAILABLE: "Business not available", BAD_PARAMETER: "Wrong parameter", NOT_FOUND: "Not found", METHOD_NOT_ALLOWED: "Wrong method", INTERNAL: "Failed on our side",
  BAD_BODY: "Wrong body", BAD_FIELD: "Wrong field", PHONE_INVALID: "Wrong mobile number", OTP_TOO_SOON: "Code asked again too soon", OTP_LIMIT: "Too many codes",
  OTP_INVALID: "Wrong code", OTP_EXPIRED: "Code expired", OTP_UNAVAILABLE: "WhatsApp sign-in not set up", OTP_SEND_FAILED: "WhatsApp didn't send", NOT_ON_WHATSAPP: "Number not on WhatsApp",
  NAME_REQUIRED: "New customer: name needed", CUSTOMER_BLOCKED: "Customer switched off", SIGN_IN_REQUIRED: "Customer not signed in", SESSION_INVALID: "Customer signed out",
  NAME_LOCKED: "Business name kept", ADDRESS_LOCKED: "Shop's address", ADDRESS_LIMIT: "Too many addresses",
};

/** docs/27 §5a — Store API keys (mock-up screens 7–8). Owner / admin only (ecommerce.keys). `?errors=<id>` opens a key's refused calls. */
export default async function StoreKeysPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const g = await storeGate("Store API keys", "ecommerce.keys");
  if (!g.ok) return g.block;
  const { session } = g;
  const sp = await searchParams;
  const errorsOf = num(sp, "errors");
  const keys = await listStoreKeys(session);
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  return (
    <div className="flex flex-col gap-2">
      <PageHeader title="Store API keys" subtitle="Your website or app sends one in the X-Store-Key header" actions={<MakeKeyButton apiBase={origin} />} />
      <StoreKeysTable keys={keys} errorsHref={`${BASE}?errors=__ID__`} openId={errorsOf} />
      <Note>One key per shop front (a website, an app). Test keys (bo_pk_test_…) work while the store is off and from any localhost port. Live keys (bo_pk_live_…) work only from the web addresses listed, and only while the store is on. Revoke is immediate.</Note>
      {errorsOf && <Errors session={session} id={errorsOf} />}
    </div>
  );
}

async function Errors({ session, id }: { session: Session; id: number }) {
  let r: Awaited<ReturnType<typeof storeKeyErrors>> | null = null;
  try { r = await storeKeyErrors(session, id); } catch (e) { if (!(e instanceof AppError)) throw e; }
  if (!r) return <SidePanel title="Refused calls" closeHref={BASE}><Alert tone="error">That key isn&apos;t in this business.</Alert></SidePanel>;
  const tz = session.business!.timeZone;
  const fromPreview = r.rows.filter((x) => x.code === "ORIGIN_NOT_ALLOWED" && x.origin).map((x) => x.origin!);
  return (
    <SidePanel title={`Refused calls · ${r.key.name}`} subtitle="The last 50. Never what was sent: only what was refused and why." closeHref={BASE}>
      {r.rows.length === 0 ? <p className="py-6 text-center text-[13.5px] text-ink-soft">Nothing refused. Every call with this key worked.</p> : (
        <ul className="divide-y divide-line-soft text-[13.5px]">
          {r.rows.map((e) => (
            <li key={e.id} className="grid grid-cols-[86px_1fr_auto] items-baseline gap-2.5 py-2">
              <span className="text-[12.5px] text-ink-soft">{fmtDateTime(e.createdAt, tz)}</span>
              <div className="min-w-0"><b className="font-semibold">{SAY[e.code] ?? e.code}</b>
                <span className="block break-all font-mono text-[12px] text-ink-soft">{e.method} {e.path.replace(/^\/api\/store\/v1/, "")}{e.origin ? ` · from ${e.origin}` : ""}</span></div>
              <span className="rounded-md bg-stop-soft px-2 py-0.5 text-[12px] font-semibold text-stop">{e.status}</span>
            </li>
          ))}
        </ul>
      )}
      {fromPreview.length > 0 && <div className="mt-3"><Note>Calls from <span className="font-mono">{[...new Set(fromPreview)].slice(0, 3).join(", ")}</span> were refused because that address isn&apos;t on this key. If it&apos;s your developer&apos;s preview, add it to a <b>test</b> key rather than a live one.</Note></div>}
    </SidePanel>
  );
}
