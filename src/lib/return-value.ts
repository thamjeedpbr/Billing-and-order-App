import Decimal from "decimal.js";

/**
 * Return value of a credit note / debit note, as return-post.ts posts it: each line is qty × unit price (tax included)
 * to 4 dp, the bill-level discount comes off in proportion (its share rounded to the cent), and the note's total is
 * rounded to the cent. The return forms show the same figure before Post, so the cashier hands back what is saved.
 * Plain module (no server imports): used by the server and by the return forms.
 */
export function returnValue(bill: { subtotal: string | number; discountAmount: string | number }, lines: Array<{ qty: string | number; unitPriceInc: string | number }>) {
  const gross = lines.reduce((a, l) => a.plus(num(l.qty).mul(num(l.unitPriceInc)).toDecimalPlaces(4)), new Decimal(0));
  const subtotal = num(bill.subtotal);
  const share = subtotal.gt(0) ? num(bill.discountAmount).div(subtotal) : new Decimal(0);
  const billShare = share.mul(gross).toDecimalPlaces(2);
  return { gross, billShare, value: gross.minus(billShare).toDecimalPlaces(2) };
}

/** A typed-in quantity that is not a positive number counts as nothing (the forms send it and the server skips it). */
function num(v: string | number) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? new Decimal(v) : new Decimal(0);
}

/**
 * Money on an invoice / purchase that has returns. `paidTotal` counts what credit notes / debit notes set against the
 * bill (their meta.creditApplied, refreshPaid in services/documents.ts) as well as money, so it is split here:
 * credited = returns set against the bill, moneyPaid = money only, due = what is still owed (never taken off twice).
 * `returns` are the bill's live (not cancelled) notes; a cancelled note has no creditApplied any more.
 */
export function billMoney(bill: { grandTotal: string | number; paidTotal: string | number }, returns: Array<{ grandTotal: string | number; meta?: unknown }>) {
  const credited = returns.reduce((a, r) => a.plus(new Decimal((r.meta as { creditApplied?: string } | null | undefined)?.creditApplied ?? 0)), new Decimal(0));
  const returned = returns.reduce((a, r) => a.plus(new Decimal(r.grandTotal)), new Decimal(0));
  const paid = new Decimal(bill.paidTotal);
  return {
    credited: credited.toNumber(),
    /** returned value not set against this bill: refunded, or left as the contact's credit */
    returnedElsewhere: returned.minus(credited).toNumber(),
    moneyPaid: Decimal.max(paid.minus(credited), 0).toNumber(),
    due: new Decimal(bill.grandTotal).minus(paid).toNumber(),
  };
}
