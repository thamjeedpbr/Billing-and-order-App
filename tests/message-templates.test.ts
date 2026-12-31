import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { MESSAGES, MESSAGE_KEYS, MESSAGE_WORDS, editedMessages, fillMessage, messageProblem, messagesFor, sampleVars, type MessageKey } from "../src/lib/message-templates";
import { REPAIR_MESSAGE_EVENTS, renderRepairMessage, repairSettings } from "../src/lib/services/repair-settings";
import { SHARE_KINDS, fillTemplate, shareTemplatesOf } from "../src/lib/share-templates";
import { rentalMessage, type RentalMsgKind } from "../src/components/rentals/messages";
import { saveMessageTemplate } from "../src/lib/services/message-templates";
import { saveRepairSettings } from "../src/lib/services/repair";

const std = (key: MessageKey, vars: Record<string, string | null | undefined>) => fillMessage(MESSAGES[key].text, { shop: "City", ...vars });
const money = (n: number) => `₹${n.toFixed(2)}`;

describe("message templates", () => {
  it("lists every message once, each with words that exist and a standard text that can be saved", () => {
    expect(MESSAGE_KEYS).toHaveLength(29);
    for (const e of REPAIR_MESSAGE_EVENTS) expect(MESSAGES).toHaveProperty([`repair.${e}`]);
    for (const k of SHARE_KINDS) expect(MESSAGES).toHaveProperty([`share.${k}`]);
    for (const k of MESSAGE_KEYS) {
      const d = MESSAGES[k];
      for (const w of [...d.words, ...(d.also ?? [])]) expect(MESSAGE_WORDS, `${k} ${w}`).toHaveProperty([w]);
      expect(messageProblem(k, d.text), k).toBeNull();
      expect(fillMessage(d.text, sampleVars(k, money, { shop: "City" })), k).not.toMatch(/[{}]|undefined/);
    }
  });

  it("says why a text can't be saved", () => {
    expect(messageProblem("feedback.google", "  ")).toMatch(/Write the message/);
    expect(messageProblem("feedback.google", "Rate us {link}")).toBe("{link} is not a word this message can fill in");
    expect(messageProblem("feedback.google", "Rate us")).toMatch(/“Google review link” is missing/);
    expect(messageProblem("share.bill", "Bill {DOCNO}: {Link}")).toBeNull(); // capitals don't matter
    expect(messageProblem("repair.ready", "Till {warranty_until}")).toBeNull(); // offered on the older screen
    expect(messageProblem("repair.ready", "x".repeat(1001))).toMatch(/under 1,000/);
  });

  it("shows a module's messages only while it is on", () => {
    expect(messagesFor({})).toEqual(["share.bill", "share.quote", "share.receipt", "contact.reminder", "contact.statement", "purchase.order"]);
    expect(messagesFor({ feedback: true })).toContain("feedback.ask");
    expect(messagesFor({ feedback: true })).not.toContain("feedback.google"); // sent from Repair CRM
    expect(messagesFor({ repair: true, feedback: true, rental: true, used_devices: true, investments: true, hrm: true })).toHaveLength(29);
  });

  it("the standard texts are what went out before they could be edited", () => {
    expect(std("contact.reminder", { customer: "Anu", due: "₹50.00", oldest_line: " (oldest bill INV-1 of 02 Dec 2026)", statement_line: " Statement: https://x/s/1" }))
      .toBe("Dear Anu, a gentle reminder from City: your balance due is ₹50.00 (oldest bill INV-1 of 02 Dec 2026). Statement: https://x/s/1 Thank you.");
    expect(std("contact.reminder", { customer: "Anu", due: "₹50.00", oldest_line: "", statement_line: "" })).toBe("Dear Anu, a gentle reminder from City: your balance due is ₹50.00. Thank you.");
    expect(std("contact.statement", { customer: "Anu", dueLine: "", link: "L" })).toBe("Dear Anu, your statement from City: L");
    expect(std("feedback.ask", { customer: null, link: "L" })).toBe("Hi, thank you for choosing us! Could you tell us how we did? It takes 10 seconds: L");
    expect(std("purchase.order", { supplier: "Metro", order_line: "", items: "1. A — 5\n2. B — 1" })).toBe("Hello Metro,\n\nPlease send us these items:\n1. A — 5\n2. B — 1\n\nPlease confirm the price and the delivery date.\n\nCity");
    expect(std("staff.payslip", { staff: "Anil", period: "P", run_no: "PR-1", gross: "₹2", net: "₹1", deductions_line: "", advance_line: "" })).toBe("Payslip — Anil\nP (PR-1)\nGross: ₹2\nNet pay: ₹1");
    expect(std("staff.payslip", { staff: "Anil", period: "P", run_no: "PR-1", gross: "₹2", net: "₹1", deductions_line: "\nDeductions: ₹1", advance_line: "\nAdvance set off: ₹0" }))
      .toBe("Payslip — Anil\nP (PR-1)\nGross: ₹2\nDeductions: ₹1\nAdvance set off: ₹0\nNet pay: ₹1");
    const d = { rentNo: "R1", customer: "Anu Raj", shop: "City", startAt: "2027-01-02T04:30:00Z", endAt: "2027-01-05T04:30:00Z", total: "₹9", link: "L", timeZone: "Asia/Kolkata" };
    const rent = (k: RentalMsgKind, x = {}) => rentalMessage(k, { ...d, ...x }, std).replace(/ (am|pm)/gi, " $1");
    expect(rent("quote", { deposit: "₹5", items: "Camera" })).toMatch(/^Hello Anu, here is your rental quote R1 for Camera: 0?2 Jan, 10:00 am to 0?5 Jan, 10:00 am\. Total ₹9, refundable deposit ₹5\. View and accept it here:\nL\n— City$/i);
    expect(rent("confirmed", { deposit: "₹5" })).toContain("Total ₹9, deposit ₹5. Details:\nL\n— City");
    expect(rent("pickup", { deposit: "₹5" })).toContain("Please bring your ID proof and the deposit of ₹5. Details:");
    expect(rent("pickup", { customer: "" })).toMatch(/^Hello, a reminder .* Please bring your ID proof\. Details:/);
    expect(rent("closed")).toBe("Hello Anu, thank you for renting with us. Rental R1 is closed — total ₹9. Your bill:\nL\n— City");
  });
});

const url = process.env.DATABASE_URL;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  try { await drizzle(client, { schema, casing: "snake_case" }).transaction(async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); } finally { await client.end(); }
}

(url ? describe : describe.skip)("saving message templates", () => {
  it("keeps wording from the older screens, saves one message at a time, and Repair settings leaves it alone", () => inRollback(async (tx) => {
    const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
    const user = (await tx.query.users.findFirst({ where: (u, { eq: is }) => is(u.businessId, business.id) }))!;
    const session = { user, business } as unknown as Session;
    const put = (settings: Record<string, unknown>) => tx.update(schema.businesses).set({ settings }).where(eq(schema.businesses.id, business.id));
    const now = async () => (await tx.select({ s: schema.businesses.settings }).from(schema.businesses).where(eq(schema.businesses.id, business.id)))[0]!.s as Record<string, unknown>;
    const save = (key: MessageKey, text: string) => tx.transaction((sp) => saveMessageTemplate(sp, session, { key, text }));

    await put({ keep: 1, shareTemplates: { bill: "Old {link}", quote: "" }, repair: { warrantyDays: 45, messages: { ready: "Old ready {shop}" } } });
    expect(editedMessages(await now())).toEqual({ "share.bill": "Old {link}", "repair.ready": "Old ready {shop}" });

    await save("feedback.google", " Please rate {google_link}\r\nThanks ");
    await save("repair.received", "Got it {customer}");
    await save("share.usedSold", "Bought: {link}");
    let v = await now();
    expect(editedMessages(v)).toEqual({ "share.bill": "Old {link}", "share.usedSold": "Bought: {link}", "repair.ready": "Old ready {shop}", "repair.received": "Got it {customer}", "feedback.google": "Please rate {google_link}\nThanks" });
    expect(v).toMatchObject({ keep: 1, repair: { warrantyDays: 45 } });
    // the senders that read the older places see it
    expect(repairSettings(v).messages.received).toBe("Got it {customer}");
    expect(fillTemplate(shareTemplatesOf(v).usedSold, { link: "L" })).toBe("Bought: L");
    expect(renderRepairMessage("Hi {Customer}", { customer: "Anu" } as never)).toBe("Hi Anu");

    // Repair settings saved from a screen opened earlier: its own fields change, the messages don't
    await saveRepairSettings(tx, session, repairSettings({ repair: { warrantyDays: 60, messages: { ready: "stale" } } }));
    v = await now();
    expect(repairSettings(v)).toMatchObject({ warrantyDays: 60, messages: { ready: "Old ready {shop}", received: "Got it {customer}" } });

    // the standard text is not kept, and a text that can't work is refused
    await save("feedback.google", MESSAGES["feedback.google"].text);
    expect((await now()).messageTemplates).toEqual({});
    await expect(save("share.bill", "No link")).rejects.toThrow("is missing");
    expect(editedMessages(await now())["share.bill"]).toBe("Old {link}");

    // a business with no settings at all
    await put({});
    await save("repair.ready", "Ready {shop}");
    expect(editedMessages(await now())).toEqual({ "repair.ready": "Ready {shop}" });
  }));
});
