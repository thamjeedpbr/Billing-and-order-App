/**
 * Amount in words for printed invoices, Indian numbering (thousand · lakh · crore):
 *   amountInWords(125430.5) → "Rupees One Lakh Twenty Five Thousand Four Hundred Thirty and Fifty Paise Only"
 */
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n: number) {
  return n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`;
}
function belowThousand(n: number) {
  const h = Math.floor(n / 100), r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? belowHundred(r) : ""].filter(Boolean).join(" ");
}

/** Whole number in words, Indian grouping. 0 → "Zero". */
export function numberInWords(value: number): string {
  let n = Math.floor(Math.abs(value));
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${numberInWords(crore)} Crore`); // > 99 crore recurses ("One Hundred Crore")
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (n) parts.push(belowThousand(n));
  return parts.join(" ");
}

export function amountInWords(value: number | string, unit = "Rupees", sub = "Paise"): string {
  const v = Math.round(Math.abs(Number(value) || 0) * 100);
  const whole = Math.floor(v / 100), fraction = v % 100;
  return `${unit} ${numberInWords(whole)}${fraction ? ` and ${belowHundred(fraction)} ${sub}` : ""} Only`;
}
