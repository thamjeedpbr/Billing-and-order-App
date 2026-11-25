import { describe, expect, it } from "vitest";
import { daysBetween, reminderStep, REMINDER_DAYS } from "@/lib/services/mail-notices";
import { expiryMail, resetMail, welcomeMail } from "@/lib/mail/templates";

describe("plan reminders (docs/12 §6a)", () => {
  it("each step day maps to itself", () => { for (const d of REMINDER_DAYS) expect(reminderStep(d)).toBe(d); });
  it("days between steps belong to the step above, so a missed day catches up once", () => {
    expect(reminderStep(29)).toBe(30); expect(reminderStep(16)).toBe(30); expect(reminderStep(14)).toBe(15);
    expect(reminderStep(8)).toBe(15); expect(reminderStep(6)).toBe(7); expect(reminderStep(4)).toBe(5);
  });
  it("nothing outside 0–30 days", () => { expect(reminderStep(31)).toBeNull(); expect(reminderStep(-1)).toBeNull(); });
  it("counts calendar days", () => { expect(daysBetween("2026-11-25", "2026-12-25")).toBe(30); expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1); expect(daysBetween("2026-11-25", "2026-11-25")).toBe(0); });
});

describe("mail templates", () => {
  it("escapes what a business typed", () => {
    const m = welcomeMail({ to: "o@x.in", ownerName: "<b>Ann</b>", businessName: "A & B", loginUrl: "https://erp.quikpair.com/login", planName: "Retail", trialEnds: "9 Dec 2026" });
    expect(m.html).toContain("&lt;b&gt;Ann&lt;/b&gt;"); expect(m.html).toContain("A &amp; B"); expect(m.html).not.toContain("<b>Ann</b>");
    expect(m.subject).toContain("A & B");
  });
  it("says when it ends", () => {
    const base = { to: "o@x.in", ownerName: "Ann", businessName: "Shop", planName: "Retail", endsOn: "25 Dec 2026", trial: false, url: "https://x/login" };
    expect(expiryMail({ ...base, daysLeft: 30 }).subject).toBe("Shop: your subscription ends in 30 days (25 Dec 2026)");
    expect(expiryMail({ ...base, daysLeft: 1 }).subject).toContain("ends tomorrow");
    expect(expiryMail({ ...base, daysLeft: 0, trial: true }).subject).toBe("Shop: your free trial ends today");
  });
  it("puts the reset link in both parts", () => {
    const m = resetMail({ to: "o@x.in", name: null, url: "https://x/reset-password?token_hash=abc&type=recovery", minutes: 60 });
    expect(m.text).toContain("token_hash=abc"); expect(m.html).toContain("token_hash=abc&amp;type=recovery");
  });
});
