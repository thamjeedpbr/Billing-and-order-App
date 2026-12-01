/**
 * Amount in words for printed documents (docs/33-print-templates.md §5 Words).
 *  - English, in the currency of the business: lakh / crore grouping where money is counted that way (INR, PKR, NPR,
 *    BDT), thousand / million / billion everywhere else.
 *      amountInWords(125430.5, "INR") → "Rupees One Lakh Twenty Five Thousand Four Hundred Thirty and Fifty Paise Only"
 *      amountInWords(4011.5, "SAR")   → "Four Thousand Eleven Saudi Riyals and Fifty Halalas Only"
 *  - Arabic (tafqit), for Saudi / Gulf bilingual invoices:
 *      amountInWordsAr(4011.5, "SAR") → "فقط أربعة آلاف وأحد عشر ريالاً سعودياً وخمسون هللة لا غير"
 * Safe to import from client components.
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

/** Currencies counted in lakh / crore (the same set lib/format.ts groups as 1,23,456.78). */
const LAKH = new Set(["INR", "PKR", "NPR", "BDT"]);

/** Whole number in words. `system` "indian" = thousand · lakh · crore; "international" = thousand · million · billion. 0 → "Zero". */
export function numberInWords(value: number, system: "indian" | "international" = "indian"): string {
  let n = Math.floor(Math.abs(value));
  if (n === 0) return "Zero";
  const parts: string[] = [];
  if (system === "indian") {
    const crore = Math.floor(n / 1e7); n %= 1e7;
    const lakh = Math.floor(n / 1e5); n %= 1e5;
    const thousand = Math.floor(n / 1e3); n %= 1e3;
    if (crore) parts.push(`${numberInWords(crore, "indian")} Crore`); // > 99 crore recurses ("One Hundred Crore")
    if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
    if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  } else {
    for (const [size, word] of [[1e12, "Trillion"], [1e9, "Billion"], [1e6, "Million"], [1e3, "Thousand"]] as const) {
      const k = Math.floor(n / size); n %= size;
      if (k) parts.push(`${numberInWords(k, "international")} ${word}`);
    }
  }
  if (n) parts.push(belowThousand(n));
  return parts.join(" ");
}

type CurrencyWords = { en: [string, string]; sub: [string, string]; prefix?: boolean };
/** [singular, plural] of the unit and its hundredth. `prefix`: "Rupees One Hundred" (India's way) instead of "One Hundred Rupees". */
const CURRENCY_WORDS: Record<string, CurrencyWords> = {
  INR: { en: ["Rupee", "Rupees"], sub: ["Paisa", "Paise"], prefix: true },
  PKR: { en: ["Rupee", "Rupees"], sub: ["Paisa", "Paisa"], prefix: true },
  NPR: { en: ["Rupee", "Rupees"], sub: ["Paisa", "Paisa"], prefix: true },
  LKR: { en: ["Rupee", "Rupees"], sub: ["Cent", "Cents"], prefix: true },
  BDT: { en: ["Taka", "Taka"], sub: ["Poisha", "Poisha"], prefix: true },
  SAR: { en: ["Saudi Riyal", "Saudi Riyals"], sub: ["Halala", "Halalas"] },
  AED: { en: ["UAE Dirham", "UAE Dirhams"], sub: ["Fils", "Fils"] },
  QAR: { en: ["Qatari Riyal", "Qatari Riyals"], sub: ["Dirham", "Dirhams"] },
  OMR: { en: ["Omani Rial", "Omani Rials"], sub: ["Baisa", "Baisa"] },
  KWD: { en: ["Kuwaiti Dinar", "Kuwaiti Dinars"], sub: ["Fils", "Fils"] },
  BHD: { en: ["Bahraini Dinar", "Bahraini Dinars"], sub: ["Fils", "Fils"] },
  EGP: { en: ["Egyptian Pound", "Egyptian Pounds"], sub: ["Piastre", "Piastres"] },
  USD: { en: ["US Dollar", "US Dollars"], sub: ["Cent", "Cents"] },
  EUR: { en: ["Euro", "Euros"], sub: ["Cent", "Cents"] },
  GBP: { en: ["Pound Sterling", "Pounds Sterling"], sub: ["Penny", "Pence"] },
  AUD: { en: ["Australian Dollar", "Australian Dollars"], sub: ["Cent", "Cents"] },
  NZD: { en: ["New Zealand Dollar", "New Zealand Dollars"], sub: ["Cent", "Cents"] },
  SGD: { en: ["Singapore Dollar", "Singapore Dollars"], sub: ["Cent", "Cents"] },
  MYR: { en: ["Ringgit", "Ringgit"], sub: ["Sen", "Sen"] },
  ZAR: { en: ["Rand", "Rand"], sub: ["Cent", "Cents"] },
  KES: { en: ["Kenyan Shilling", "Kenyan Shillings"], sub: ["Cent", "Cents"] },
};

/** Split an amount into whole units and hundredths (rounded half up on the absolute value). */
function split(value: number | string) {
  const v = Math.round(Math.abs(Number(value) || 0) * 100);
  return { whole: Math.floor(v / 100), fraction: v % 100 };
}

/**
 * The amount in English words, in `currencyCode` (ISO 4217; default INR, the way India-only bills always printed).
 * An unknown code prints its code: "One Hundred XYZ Only".
 */
export function amountInWords(value: number | string, currencyCode = "INR"): string {
  const code = (currencyCode || "INR").toUpperCase();
  const cw = CURRENCY_WORDS[code];
  const { whole, fraction } = split(value);
  const words = numberInWords(whole, LAKH.has(code) ? "indian" : "international");
  const unit = cw ? cw.en[whole === 1 ? 0 : 1] : code;
  const sub = cw && fraction ? ` and ${belowHundred(fraction)} ${cw.sub[fraction === 1 ? 0 : 1]}` : fraction ? ` and ${fraction}/100` : "";
  return cw?.prefix ? `${cw.en[1]} ${words}${sub} Only` : `${words} ${unit}${sub} Only`;
}

// ---------------------------------------------------------------- Arabic (tafqit)

const AR_ONES = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة", "عشرة", "أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر", "خمسة عشر", "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر"];
const AR_TENS = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
const AR_HUNDREDS = ["", "مائة", "مائتان", "ثلاثمائة", "أربعمائة", "خمسمائة", "ستمائة", "سبعمائة", "ثمانمائة", "تسعمائة"];

function arBelowThousand(n: number): string {
  const h = Math.floor(n / 100), r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(AR_HUNDREDS[h]!);
  if (r) {
    if (r < 20) parts.push(AR_ONES[r]!);
    else {
      const o = r % 10, t = Math.floor(r / 10);
      // units come first in Arabic: واحد وعشرون
      parts.push(o ? `${AR_ONES[o]} و${AR_TENS[t]}` : AR_TENS[t]!);
    }
  }
  return parts.join(" و");
}

/** [one, two, 3–10 (plural), 11+ (singular accusative)] of thousand / million / billion. */
const AR_SCALES: Array<[number, [string, string, string, string]]> = [
  [1e9, ["مليار", "ملياران", "مليارات", "مليارًا"]],
  [1e6, ["مليون", "مليونان", "ملايين", "مليونًا"]],
  [1e3, ["ألف", "ألفان", "آلاف", "ألفًا"]],
];

function arScale(k: number, w: [string, string, string, string]) {
  if (k === 1) return w[0];
  if (k === 2) return w[1];
  const last = k % 100;
  if (last >= 3 && last <= 10) return `${arBelowThousand(k)} ${w[2]}`;
  if (last >= 11) return `${arBelowThousand(k)} ${w[3]}`;
  return `${arBelowThousand(k)} ${w[0]}`; // 100, 200, 101 … thousand: genitive singular (مائة ألف)
}

/** Whole number in Arabic words. 0 → "صفر". */
export function numberInWordsAr(value: number): string {
  let n = Math.floor(Math.abs(value));
  if (n === 0) return "صفر";
  const parts: string[] = [];
  for (const [size, w] of AR_SCALES) {
    const k = Math.floor(n / size); n %= size;
    if (k) parts.push(k >= 1000 ? `${numberInWordsAr(k)} ${w[3]}` : arScale(k, w));
  }
  if (n) parts.push(arBelowThousand(n));
  return parts.join(" و");
}

type ArCurrency = { unit: [string, string, string, string]; sub: [string, string, string, string] };
/** [1, 2, 3–10, 11+] forms, e.g. ريال · ريالان · ريالات · ريالاً. */
const AR_CURRENCY: Record<string, ArCurrency> = {
  SAR: { unit: ["ريال سعودي", "ريالان سعوديان", "ريالات سعودية", "ريالاً سعودياً"], sub: ["هللة", "هللتان", "هللات", "هللة"] },
  AED: { unit: ["درهم إماراتي", "درهمان إماراتيان", "دراهم إماراتية", "درهماً إماراتياً"], sub: ["فلس", "فلسان", "فلوس", "فلساً"] },
  QAR: { unit: ["ريال قطري", "ريالان قطريان", "ريالات قطرية", "ريالاً قطرياً"], sub: ["درهم", "درهمان", "دراهم", "درهماً"] },
  OMR: { unit: ["ريال عماني", "ريالان عمانيان", "ريالات عمانية", "ريالاً عمانياً"], sub: ["بيسة", "بيستان", "بيسات", "بيسة"] },
  KWD: { unit: ["دينار كويتي", "ديناران كويتيان", "دنانير كويتية", "ديناراً كويتياً"], sub: ["فلس", "فلسان", "فلوس", "فلساً"] },
  BHD: { unit: ["دينار بحريني", "ديناران بحرينيان", "دنانير بحرينية", "ديناراً بحرينياً"], sub: ["فلس", "فلسان", "فلوس", "فلساً"] },
  EGP: { unit: ["جنيه مصري", "جنيهان مصريان", "جنيهات مصرية", "جنيهاً مصرياً"], sub: ["قرش", "قرشان", "قروش", "قرشاً"] },
  USD: { unit: ["دولار أمريكي", "دولاران أمريكيان", "دولارات أمريكية", "دولاراً أمريكياً"], sub: ["سنت", "سنتان", "سنتات", "سنتاً"] },
  INR: { unit: ["روبية هندية", "روبيتان هنديتان", "روبيات هندية", "روبية هندية"], sub: ["بيسة", "بيستان", "بيسات", "بيسة"] },
};

/** Counted noun after a number in Arabic: 1 and 2 stand alone, 3–10 plural, 11–99 accusative singular, round hundreds etc. singular. */
function arCounted(n: number, f: [string, string, string, string]) {
  if (n === 1) return f[0];
  if (n === 2) return f[1];
  const last = n % 100;
  if (last >= 3 && last <= 10) return `${numberInWordsAr(n)} ${f[2]}`;
  if (last >= 11 && last <= 99) return `${numberInWordsAr(n)} ${f[3]}`;
  return `${numberInWordsAr(n)} ${f[0]}`; // 100, 1000, 1200 … take the genitive singular
}

/** The amount in Arabic words: "فقط … لا غير". Unknown currencies print the number with the code. */
export function amountInWordsAr(value: number | string, currencyCode = "SAR"): string {
  const code = (currencyCode || "SAR").toUpperCase();
  const c = AR_CURRENCY[code];
  const { whole, fraction } = split(value);
  const main = c ? (whole === 0 ? `صفر ${c.unit[0]}` : arCounted(whole, c.unit)) : `${numberInWordsAr(whole)} ${code}`;
  const sub = c && fraction ? ` و${arCounted(fraction, c.sub)}` : "";
  return `فقط ${main}${sub} لا غير`;
}
