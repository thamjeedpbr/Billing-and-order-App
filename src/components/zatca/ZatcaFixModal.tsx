"use client";
import { Modal } from "@/components/ui/Modal";
import { Button, LinkButton } from "@/components/ui";
import { PREFLIGHT_PREFIX } from "@/lib/zatca/preflight-text";

/**
 * A bill ZATCA would reject was stopped before saving (docs/mockups/zatca-phase-a.html §2): what is missing, and the
 * ways on — fill in the customer (opens in a new tab, the bill stays here), bill as walk-in, or go back.
 */
export function ZatcaFixModal({ message, contactId, onWalkIn, onClose }: { message: string; contactId: number | null; onWalkIn?: () => void; onClose: () => void }) {
  const body = message.startsWith(PREFLIGHT_PREFIX) ? message.slice(PREFLIGHT_PREFIX.length).replace(/^\s*[—-]\s*/, "") : message;
  const cut = body.indexOf(": ");
  const lead = cut > 0 ? body.slice(0, cut) : body;
  // "street, building number (4 digits), district" — split on commas outside brackets
  const items = cut > 0 ? body.slice(cut + 2).replace(/\.$/, "").split(/,\s(?![^(]*\))/).filter(Boolean) : [];
  return (
    <Modal title={PREFLIGHT_PREFIX} onClose={onClose} width="w-[480px]" top>
      <p className="mb-2 text-[14px]">{items.length ? `${lead}:` : body}</p>
      {items.length > 0 && <ul className="mb-3 ml-5 list-disc text-[14px]">{items.map((x) => <li key={x}>{x}</li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        {contactId && <LinkButton href={`/contacts/${contactId}/edit`} target="_blank" variant="primary">Fill in customer details</LinkButton>}
        {onWalkIn && <Button variant="secondary" onClick={onWalkIn}>Bill as walk-in instead</Button>}
        <Button variant="ghost" onClick={onClose}>Back</Button>
      </div>
      <p className="mt-2 text-[12.5px] text-ink-soft">Nothing is saved until this is fixed. After filling in the details, bill again.</p>
    </Modal>
  );
}
