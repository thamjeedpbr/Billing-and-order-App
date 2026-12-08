/**
 * docs/39 §12 (V1) — the company check with Quikpair, the parts without Electron (tested in tests/desktop-company-check.test.ts):
 * what a licence says about the company (for the Companies window and the Sync result), and what changed between the
 * licence the PC held and the one Super admin's changes produced.
 */
export type LicenceTerms = {
  business: string;
  plan: string;
  setups?: string[];
  features?: { modules?: string[]; maxUsers?: number | null; maxLocations?: number | null };
  status: string;
  renewBy: string;
  graceUntil: string;
  paidUntil?: string | null;
  /** V2 (docs/39 §12.6): an offline company's registered details, from Super admin */
  company?: CompanyTerms | null;
};

export type CompanyTerms = {
  v: number; name: string; country: string; taxNumber: string | null; shopType: string; shopName: string;
  address: string | null; phone: string | null; state: string | null; stateCode: string | null; ownerName: string; ownerEmail: string;
};

export type Standing = {
  plan: string;
  /** the paid period ends (null = no end, or an older licence that doesn't say) */
  paidUntil: string | null;
  /** valid → normal; grace → works, check online soon; read_only → nothing new may be entered */
  state: "valid" | "grace" | "read_only";
  status: string;
  renewBy: string;
  graceUntil: string;
  setup: string;
};

const DAY = 86400_000;

/** A setup list in the words the shop sees (docs/18 §0). */
export function setupLabel(setups: string[] | undefined): string {
  const s = setups ?? [];
  if (s.includes("direct")) return "Your own database (D)";
  if (s.includes("per_pc")) return "Every PC syncs with the website (C)";
  if (s.includes("hub_sync")) return "Shop PC + cloud sync (B)";
  if (s.includes("offline_hub")) return "This PC keeps the data (A)";
  return "Website only";
}

/** The same rule as the app server (src/lib/licence/licence.ts licenceState). */
export function standingOf(l: LicenceTerms, now = Date.now()): Standing {
  const renewBy = new Date(l.renewBy).getTime(), grace = new Date(l.graceUntil).getTime();
  const state = l.status !== "active" ? "read_only" : now <= renewBy ? "valid" : now <= grace ? "grace" : "read_only";
  return { plan: l.plan, paidUntil: l.paidUntil ?? null, state, status: l.status, renewBy: l.renewBy, graceUntil: l.graceUntil, setup: setupLabel(l.setups) };
}

const day = (iso: string | null | undefined) => {
  if (!iso) return "no end date";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};
const moduleName = (m: string) => m.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const limit = (n: number | null | undefined) => (n == null ? "no limit" : String(n));
const STATUS: Record<string, string> = { active: "Active", suspended: "Suspended", expired: "Ended", revoked: "Blocked" };

/** What changed, as lines for the Sync result ("Plan: Shop → Shop Pro"). Dates of renewal alone aren't a change. */
export function changesBetween(was: LicenceTerms | null, now: LicenceTerms): string[] {
  if (!was) return [];
  const out: string[] = [];
  if (was.business !== now.business) out.push(`Name: ${was.business} → ${now.business}`);
  if (was.plan !== now.plan) out.push(`Plan: ${was.plan} → ${now.plan}`);
  if (was.status !== now.status) out.push(`Status: ${STATUS[was.status] ?? was.status} → ${STATUS[now.status] ?? now.status}`);
  const a = setupLabel(was.setups), b = setupLabel(now.setups);
  if (a !== b) out.push(`Setup: ${a} → ${b}`);
  // a licence without a module list means every module
  const mw = was.features?.modules, mn = now.features?.modules;
  if (mw || mn) {
    if (!mw) out.push(`Modules: now ${mn!.length ? mn!.map(moduleName).join(", ") : "none"} (was all)`);
    else if (!mn) out.push("Modules: all modules");
    else {
      const add = mn.filter((m) => !mw.includes(m)), rem = mw.filter((m) => !mn.includes(m));
      if (add.length || rem.length) out.push(`Modules: ${[...add.map((m) => `+ ${moduleName(m)}`), ...rem.map((m) => `− ${moduleName(m)}`)].join(", ")}`);
    }
  }
  if ((was.features?.maxUsers ?? null) !== (now.features?.maxUsers ?? null)) out.push(`Users: ${limit(was.features?.maxUsers)} → ${limit(now.features?.maxUsers)}`);
  if ((was.features?.maxLocations ?? null) !== (now.features?.maxLocations ?? null)) out.push(`Shops: ${limit(was.features?.maxLocations)} → ${limit(now.features?.maxLocations)}`);
  // an older licence doesn't carry the paid period: its first appearance isn't a change
  if (was.paidUntil !== undefined && (was.paidUntil ?? null) !== (now.paidUntil ?? null)) out.push(`Valid until: ${day(was.paidUntil)} → ${day(now.paidUntil)}`);
  // V2: the registered details (the name is already above). A first copy of them isn't a change.
  const cw = was.company, cn = now.company;
  if (cw && cn && cw.v !== cn.v) {
    const show = (v: string | null) => v || "—";
    const pairs: Array<[string, string | null, string | null]> = [
      [cn.country === "IN" ? "GSTIN" : "Tax number", cw.taxNumber, cn.taxNumber], ["Shop", cw.shopName, cn.shopName],
      ["Shop address", cw.address, cn.address], ["Phone", cw.phone, cn.phone],
      ["State", cw.state && `${cw.state}${cw.stateCode ? ` (${cw.stateCode})` : ""}`, cn.state && `${cn.state}${cn.stateCode ? ` (${cn.stateCode})` : ""}`],
      ["Owner", `${cw.ownerName} · ${cw.ownerEmail}`, `${cn.ownerName} · ${cn.ownerEmail}`],
    ];
    for (const [label, a, b] of pairs) if ((a ?? null) !== (b ?? null)) out.push(`${label}: ${show(a)} → ${show(b)}`);
  }
  return out;
}

/** "12 min ago", "yesterday 18:02" — for the Companies window and the Sync result. */
export function ago(t: number | null | undefined, now = Date.now()): string {
  if (!t) return "never";
  const m = Math.round((now - t) / 60000);
  if (m < 2) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = new Date(t);
  if (d.toDateString() === new Date(now - DAY).toDateString()) return `yesterday ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export const fmtDay = day;
