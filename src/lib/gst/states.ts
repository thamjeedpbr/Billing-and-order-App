/**
 * GST state / UT codes (the first two digits of a GSTIN and the "place of supply" of a return). 97 = Other Territory,
 * 96 = Other Countries (exports). Used by the GST returns (docs/modules/reports.md §GST returns).
 */
export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
  "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
  "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
  "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra", "28": "Andhra Pradesh (before division)", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala",
  "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
  "96": "Other Countries", "97": "Other Territory",
};

const norm = (v: string) => v.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const BY_NAME: Record<string, string> = Object.fromEntries(Object.entries(GST_STATES).map(([c, n]) => [norm(n), c]));
Object.assign(BY_NAME, { orissa: "21", pondicherry: "34", newdelhi: "07", nctofdelhi: "07", jammuandkashmir: "01", andhrapradesh: "37", damananddiu: "26", dadraandnagarhaveli: "26" });

/** A two-digit code from what an address holds: a code ("32", "3"), or a state name ("Kerala"). null when unknown. */
export function stateCode(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  if (!t) return null;
  if (/^\d{1,2}$/.test(t)) { const c = t.padStart(2, "0"); return GST_STATES[c] ? c : null; }
  return BY_NAME[norm(t)] ?? null;
}

/** "32-Kerala", the way the GST portal's offline tool writes a place of supply. */
export function stateLabel(code: string | null | undefined): string {
  if (!code) return "—";
  return GST_STATES[code] ? `${code}-${GST_STATES[code]}` : code;
}

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A GSTIN in the right shape, with a known state and a matching check digit (the mod-36 rule GSTN publishes). */
export function validGstin(v: string | null | undefined): boolean {
  const g = (v ?? "").trim().toUpperCase();
  if (!GSTIN_RE.test(g) || !GST_STATES[g.slice(0, 2)]) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(g[i]!) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === g[14];
}
