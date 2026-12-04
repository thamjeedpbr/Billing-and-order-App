import type { PublicShop } from "@/lib/services/public-docs";
import { businessCountry } from "@/lib/countries";
import { formatPhone, waLink, waNumber } from "@/lib/phone";
import { taxWords } from "@/lib/tax-system";

/** Shared by the public statement and the shared invoice: who the business is, and how to reach the shop. */

// the shop's number is in the business's own country: its dialling code, never an assumed +91 (docs/06 §Phone numbers)
const telHref = (m: string, countryId: number | null | undefined) => `tel:+${waNumber(m, businessCountry({ countryId }))}`;
const wa = (m: string, countryId: number | null | undefined, text: string) => waLink(m, businessCountry({ countryId }), text);

const PhoneIcon = ({ className = "h-[18px] w-[18px]" }: { className?: string }) => <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.9} aria-hidden><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></svg>;
const WhatsAppIcon = ({ className = "h-5 w-5" }: { className?: string }) => <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2m0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2m4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.4-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.2c0-.1-.2-.2-.5-.3" /></svg>;

type Biz = { name: string; logoUrl?: string | null; taxLabel1?: string | null; taxNumber1?: string | null; countryId?: number | null };

/** Logo (or initials), name, tax number and the shop phone, with round Call / WhatsApp buttons. */
export function ShopHeader({ business: b, shop, waText }: { business: Biz; shop: PublicShop | null; waText: string }) {
  const initials = b.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const phone = shop?.mobile ?? null;
  return (
    <header className="flex items-center gap-3 border-b border-line-soft px-4 py-4 sm:px-6">
      {b.logoUrl
        // eslint-disable-next-line @next/next/no-img-element -- tenant-uploaded logo on an arbitrary host
        ? <img src={b.logoUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl border border-line-soft object-contain" />
        : <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand text-[15px] font-bold text-white print:hidden">{initials}</div>}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[16px] font-bold leading-tight sm:text-[18px]">{b.name}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-3 text-[12px] text-ink-soft">
          {b.taxNumber1 && <span>{b.taxLabel1 || taxWords(b).number} {b.taxNumber1}</span>}
          {phone && <span className="tabular-nums">{formatPhone(phone, businessCountry(b))}</span>}
        </div>
      </div>
      {phone && (
        <div className="flex shrink-0 gap-1.5 print:hidden">
          <a href={telHref(phone, b.countryId)} aria-label={`Call ${b.name}`} className="flex h-10 w-10 items-center justify-center rounded-full border border-line text-ink-soft hover:bg-zebra"><PhoneIcon /></a>
          <a href={wa(phone, b.countryId, waText)} aria-label={`Message ${b.name} on WhatsApp`} className="flex h-10 w-10 items-center justify-center rounded-full bg-[#25d366] text-white hover:brightness-95"><WhatsAppIcon /></a>
        </div>
      )}
    </header>
  );
}

/** "Contact the shop": branch, number (tap to call), address, email / website, and big Call / WhatsApp / Directions. */
export function ContactShopCard({ businessName, shop, waText, countryId }: { businessName: string; shop: PublicShop | null; waText: string; countryId?: number | null }) {
  if (!shop || !(shop.mobile || shop.address || shop.email)) return null;
  const phone = shop.mobile;
  const mapsUrl = shop.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${businessName} ${shop.address}`)}` : null;
  return (
    <section className="mt-5 rounded-xl border border-line bg-zebra/60 p-4 print:border-0 print:bg-transparent print:p-0">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Contact the shop</h2>
      <div className="mt-1 text-[15px] font-bold">{businessName}{shop.name && shop.name !== businessName ? <span className="font-medium text-ink-soft"> · {shop.name}</span> : null}</div>
      {phone && <a href={telHref(phone, countryId)} className="mt-0.5 block text-[18px] font-semibold tabular-nums text-brand">{formatPhone(phone, businessCountry({ countryId }))}</a>}
      {shop.address && <p className="mt-1 text-[12.5px] leading-snug text-ink-soft">{shop.address}</p>}
      {(shop.email || shop.website) && (
        <p className="mt-1 flex flex-wrap gap-x-3 text-[12.5px]">
          {shop.email && <a href={`mailto:${shop.email}`} className="text-brand hover:underline">{shop.email}</a>}
          {shop.website && <a href={shop.website.startsWith("http") ? shop.website : `https://${shop.website}`} target="_blank" rel="noopener noreferrer" className="text-brand hover:underline">{shop.website.replace(/^https?:\/\//, "")}</a>}
        </p>
      )}
      {(phone || mapsUrl) && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:flex print:hidden">
          {phone && <a href={telHref(phone, countryId)} className="flex h-11 items-center justify-center gap-2 rounded-xl bg-brand px-5 text-[14px] font-bold text-white hover:bg-brand-2"><PhoneIcon />Call</a>}
          {phone && <a href={wa(phone, countryId, waText)} className="flex h-11 items-center justify-center gap-2 rounded-xl bg-[#25d366] px-5 text-[14px] font-bold text-white hover:brightness-95"><WhatsAppIcon className="h-[18px] w-[18px]" />WhatsApp</a>}
          {mapsUrl && (
            <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="col-span-2 flex h-11 items-center justify-center gap-2 rounded-xl border border-line bg-white px-5 text-[14px] font-semibold text-ink hover:bg-zebra sm:col-span-1">
              <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden><path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></svg>
              Directions
            </a>
          )}
        </div>
      )}
    </section>
  );
}
