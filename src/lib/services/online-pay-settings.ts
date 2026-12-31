import "server-only";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { getDb, schema as s } from "@/lib/db/client";
import { seal } from "@/lib/db/secret-box";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { keyIdMode, rzp } from "@/lib/razorpay";
import { keysOf, paymentAccountOf, razorpayMethodTx, type Mode, type PaymentAccount } from "./online-pay";
import type { Tx } from "./stock";
import { logEvent } from "@/lib/db/log";

/**
 * docs/27 §7d — Online store › Online payments: the shop connects its own Razorpay account (permission
 * ecommerce.payments). Secrets are sealed and never sent back: the screen sees the last four characters only.
 */

export type PaymentAccountView = {
  mode: Mode; connected: boolean; keyId: string; secretTail: string | null; webhookSet: boolean; webhookTail: string | null; webhookUrl: string | null;
  checkedAt: string | null; checkError: string | null;
  onCheckout: boolean; onBills: boolean; onlineOnly: boolean; whenLess: "refund" | "keep";
};

const tailOf = (v: string | null) => (v ? v.split("|")[1] ?? null : null);
const DEFAULTS = { onCheckout: true, onBills: true, onlineOnly: false, whenLess: "refund" as const };

function view(mode: Mode, a: PaymentAccount | null, base: string): PaymentAccountView {
  if (!a) return { mode, connected: false, keyId: "", secretTail: null, webhookSet: false, webhookTail: null, webhookUrl: null, checkedAt: null, checkError: null, ...DEFAULTS };
  return {
    mode, connected: true, keyId: a.keyId, secretTail: tailOf(a.keySecret) || null, webhookSet: !!a.webhookSecret, webhookTail: tailOf(a.webhookSecret) || null,
    webhookUrl: `${base}/api/store/razorpay/${a.businessId}.${a.webhookToken}`,
    checkedAt: a.checkedAt?.toISOString() ?? null, checkError: a.checkError,
    onCheckout: a.onCheckout, onBills: a.onBills, onlineOnly: a.onlineOnly, whenLess: a.whenLess,
  };
}

export async function paymentAccountsView(session: Session, base: string): Promise<{ test: PaymentAccountView; live: PaymentAccountView }> {
  const db = await getDb();
  const bid = session.business!.id;
  const [t, l] = await Promise.all([paymentAccountOf(db, bid, "test"), paymentAccountOf(db, bid, "live")]);
  return { test: view("test", t, base), live: view("live", l, base) };
}

/** For the screens without the key: is online payment on, and where (no keys, no addresses). */
export async function onlinePayStatus(businessId: number): Promise<{ live: boolean; test: boolean; onCheckout: boolean; onBills: boolean }> {
  const db = await getDb();
  const [t, l] = await Promise.all([paymentAccountOf(db, businessId, "test"), paymentAccountOf(db, businessId, "live")]);
  return { live: !!l, test: !!t, onCheckout: !!(l ?? t)?.onCheckout, onBills: !!(l ?? t)?.onBills };
}

/** For the QR menu's settings: which Razorpay keys are connected, and is the live webhook set. No keys. */
export async function razorpayReady(businessId: number): Promise<{ live: boolean; test: boolean; webhook: boolean }> {
  const db = await getDb();
  const [t, l] = await Promise.all([paymentAccountOf(db, businessId, "test"), paymentAccountOf(db, businessId, "live")]);
  return { live: !!l, test: !!t, webhook: !!l?.webhookSecret };
}

export type SavePaymentAccountInput = {
  mode: Mode; keyId: string; keySecret: string | null; webhookSecret: string | null;
  onCheckout: boolean; onBills: boolean; onlineOnly: boolean; whenLess: "refund" | "keep";
};

const sealed = async (v: string) => `${await seal(v)}|${v.length > 8 ? v.slice(-4) : ""}`;

/** Save one mode's keys and switches. A secret left empty keeps the saved one; a new account needs the key secret. */
export async function savePaymentAccountTx(tx: Tx, session: Session, input: SavePaymentAccountInput) {
  const bid = session.business!.id;
  const keyId = input.keyId.trim();
  const m = keyIdMode(keyId);
  if (!m) throw new AppError("A Razorpay key ID starts with rzp_test_ or rzp_live_", "keyId");
  if (m !== input.mode) throw new AppError(input.mode === "live" ? "This is a test key — put it under Test, or paste the live key (rzp_live_…)" : "This is a live key — put it under Live, or paste the test key (rzp_test_…)", "keyId");
  const cur = await paymentAccountOf(tx, bid, input.mode);
  const secret = input.keySecret?.trim() || null;
  const hook = input.webhookSecret?.trim() || null;
  if (!cur && !secret) throw new AppError("Paste the key secret too (shown once when the key is made in Razorpay)", "keySecret");
  if (secret && (secret.length < 10 || /\s/.test(secret))) throw new AppError("That doesn't look like a key secret", "keySecret");
  if (hook && (hook.length < 6 || /\s/.test(hook))) throw new AppError("That doesn't look like a webhook secret", "webhookSecret");
  const switches = { onCheckout: input.onCheckout, onBills: input.onBills, onlineOnly: input.onlineOnly && input.onCheckout, whenLess: input.whenLess };
  const changedKeys = !cur || cur.keyId !== keyId || !!secret;
  const values = {
    keyId, ...(secret ? { keySecret: await sealed(secret) } : {}), ...(hook ? { webhookSecret: await sealed(hook) } : {}),
    // new keys: the last check no longer says anything about them
    ...(changedKeys ? { checkedAt: null, checkError: null } : {}),
    ...switches, updatedBy: session.user.id, updatedAt: new Date(),
  };
  if (cur) await tx.update(s.ecomPaymentAccounts).set(values).where(eq(s.ecomPaymentAccounts.id, cur.id));
  else await tx.insert(s.ecomPaymentAccounts).values({ businessId: bid, provider: "razorpay", mode: input.mode, keySecret: values.keySecret!, webhookToken: ulid().toLowerCase(), ...values });
  // the payment method money comes in under, made once
  await razorpayMethodTx(tx, bid);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "ecom_payment_account", entityId: cur?.id ?? 0, action: cur ? "updated" : "connected",
    changes: { mode: input.mode, keyId, secret: !!secret, webhookSecret: !!hook, ...switches } });
  return { mode: input.mode, changedKeys };
}

/** Check the keys: one authenticated read at Razorpay. Saves when it worked, or what Razorpay said. */
export async function checkPaymentAccount(session: Session, mode: Mode) {
  const db = await getDb();
  const a = await paymentAccountOf(db, session.business!.id, mode);
  if (!a) throw new AppError("Save the keys first");
  const keys = await keysOf(a);
  const r = keys ? await rzp.check(keys) : { ok: false as const, error: "The saved key secret can't be read on this server: paste it again", status: 0, retry: false };
  await db.update(s.ecomPaymentAccounts).set(r.ok ? { checkedAt: new Date(), checkError: null } : { checkError: r.error.slice(0, 300) }).where(eq(s.ecomPaymentAccounts.id, a.id));
  return r.ok ? { ok: true as const } : { ok: false as const, error: r.error };
}

/** Disconnect one mode: its keys are deleted; payments already taken stay in the books. */
export async function disconnectPaymentAccountTx(tx: Tx, session: Session, mode: Mode) {
  const bid = session.business!.id;
  const [a] = await tx.delete(s.ecomPaymentAccounts).where(and(eq(s.ecomPaymentAccounts.businessId, bid), eq(s.ecomPaymentAccounts.mode, mode))).returning({ id: s.ecomPaymentAccounts.id });
  if (!a) throw new AppError("Not connected");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "ecom_payment_account", entityId: a.id, action: "disconnected", changes: { mode } });
  return { mode };
}
