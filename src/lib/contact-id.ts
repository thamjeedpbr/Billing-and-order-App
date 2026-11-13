/**
 * The identity document kept on a contact (contacts.id_type / id_number / id_verified_at / id_verified_by): rentals ask
 * for it before Confirm (Settings › Rental), and used-phone sellers reuse the same fields. Pure — screens and services read it.
 */
export const CONTACT_ID_TYPES = ["aadhaar", "pan", "driving_licence", "passport", "voter_id", "national_id", "other"] as const;
export type ContactIdType = (typeof CONTACT_ID_TYPES)[number];
export const CONTACT_ID_LABEL: Record<ContactIdType, string> = {
  aadhaar: "Aadhaar", pan: "PAN", driving_licence: "Driving licence", passport: "Passport", voter_id: "Voter ID", national_id: "National ID", other: "Other ID",
};
export const contactIdLabel = (t: string | null | undefined) => (t ? CONTACT_ID_LABEL[t as ContactIdType] ?? t : "ID");
/** "XXXX 1234": an ID number with all but its last four characters hidden (lists and prints). */
export function maskId(n: string | null | undefined): string {
  if (!n) return "";
  const v = n.trim();
  return v.length <= 4 ? v : `${"•".repeat(Math.min(v.length - 4, 8))}${v.slice(-4)}`;
}
