import { MESSAGES, MESSAGE_MAX, MESSAGE_WORDS, type MessageKey } from "@/lib/message-templates";

/**
 * "Copy for AI" on Settings › Message templates (docs/modules/settings.md §Message templates): the messages, what each
 * `{word}` means and the rules the save check enforces, as one text to paste into ChatGPT or any AI agent.
 * Names, words and texts come from lib/message-templates.ts; only what an AI needs on top is written here. Pure.
 */

/** What a word means, where its button label doesn't say enough. */
const ABOUT: Record<string, string> = {
  device: "the item or device this is about", status: "current status of the job", total: "full amount", due: "amount still to pay",
  estimate: "estimated repair cost", track_link: "web link where the customer follows the repair", paid: "total paid so far, not only the last payment",
  link: "web link the person opens", dueLine: "the balance, only when something is due", from: "start date and time", to: "end date and time",
  items: "numbered list, one item per line", google_link: "opens the shop's Google review page",
};
/** Words that bring their own space and punctuation, and vanish when there is nothing to say. */
const joins = (w: string) => w.endsWith("_line") || w === "dueLine";

type Extra = { to?: string; note?: string; /** offered on the screen, but wrong or confusing in this message */ avoid?: string[] };
const EXTRA: Partial<Record<MessageKey, Extra>> = {
  "repair.received": { avoid: ["total", "due", "estimate"], note: "The final bill is usually not known yet, so do not mention an amount." },
  "repair.waiting_approval": { note: "The customer approves the new total on the tracking link." },
  "repair.cancelled": { note: "Used both for cancelled jobs and for items returned unrepaired. {status} says which one, so keep it." },
  "repair.general": { note: "Must make sense with any status." },
  "feedback.repair": { note: "Ask for an honest opinion. Do not ask for 5 stars or offer a gift for it." },
  "feedback.ask": { note: "Used for repairs, rentals, used devices and bills, so do not mention a repair or an item. Do not ask for 5 stars or offer a gift for it." },
  "feedback.google": { note: "Ask for an honest review. Do not ask for 5 stars or offer a gift for it." },
  "share.quote": { avoid: ["paid", "dueLine"], note: "This is an offer, not a bill. Do not mention payments or a balance." },
  "share.receipt": { avoid: ["amount"], note: "Keep {link}." },
  "share.usedSold": { to: "the person who bought the device" },
  "share.usedBought": { to: "the person who sold the device to the shop", note: "The shop is paying here: {customer} is the seller, {paid} is what the shop paid and {dueLine} is what the shop still owes. Do not ask the seller for money." },
  "contact.reminder": { note: "Stay polite. No threats, penalties or deadlines." },
  "contact.statement": { to: "the customer or supplier", note: "Suppliers get it too, so do not ask for payment." },
  "contact.investment": { to: "the investor", note: "Do not promise profit or returns." },
  "rental.quote": { avoid: ["deposit_line"], note: "The customer accepts the quote on the link." },
  "rental.overdue": { note: "Firm but polite." },
  "purchase.order": { to: "the supplier", note: "Put {items} on its own line." },
  "staff.payslip": { to: "the staff member", note: "Keep {deductions_line}{advance_line} straight after {gross}: each starts its own new line." },
};

const usedIn = (text: string) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!.toLowerCase()));

/** `text`: the wording on the screen now; `samples`: `sampleVars` in the shop's own money and name. */
export function messageAiPrompt(keys: readonly MessageKey[], text: (k: MessageKey) => string, samples: (k: MessageKey) => Record<string, string>): string {
  const many = keys.length > 1;
  const one = (k: MessageKey, i: number) => {
    const d = MESSAGES[k], x = EXTRA[k] ?? {}, now = text(k), used = usedIn(now), sample = samples(k);
    // what the shop already uses is always explained, even a word the screen no longer offers
    const words = [...d.words.filter((w) => !x.avoid?.includes(w) || used.has(w.toLowerCase())), ...(d.also ?? []).filter((w) => !d.words.includes(w) && used.has(w.toLowerCase()))];
    return [
      `## ${many ? `${i + 1}. ` : ""}${d.group}: ${d.label}`,
      `Key: ${k}`,
      `When it is used: ${d.when}`,
      `Sent to: ${x.to ?? "the customer"}`,
      ...(d.need ? [`MUST contain: {${d.need}}`] : []),
      ...(x.note ? [`Note: ${x.note}`] : []),
      "Placeholders allowed:",
      ...words.map((w) => `- {${w}} = ${MESSAGE_WORDS[w]!.label}${ABOUT[w] ? ` (${ABOUT[w]})` : ""}${joins(w) ? " [JOIN]" : ""}; example: ${JSON.stringify(sample[w] ?? "")}`),
      "Current text:",
      "<<<", now, ">>>",
    ].join("\n");
  };
  return `You are writing WhatsApp message templates for a shop's billing app. ${many ? `There are ${keys.length} templates` : "There is 1 template"} below.

# RULES
1. In each template, use only the placeholders listed for it. The app replaces them with real data. Do not invent new ones.
2. Copy placeholders exactly, in English, with the curly brackets. Never translate or rename them.
3. If a template says MUST contain, the app will not save it without that placeholder.
4. Placeholders marked [JOIN] bring their own space or new line and their own punctuation, and are empty when there is nothing to say. Put them straight after the text before them, with no space. Do not repeat their words yourself. The message must read well without them.
5. The words inside [JOIN] placeholders always come out in English. If I ask for another language, tell me this and leave them in place.
6. Amounts already have their currency sign. Do not write one before a placeholder.
7. Leave a space or a new line on both sides of a link placeholder, and no full stop straight after it.
8. Keep each template under ${MESSAGE_MAX.toLocaleString("en-IN")} characters. Shorter is better.
9. Line breaks, emojis and WhatsApp *bold* are allowed. Do not use Markdown headings, tables or [text](link) links.
10. Do not add prices, dates, warranty, terms or promises that I did not give you.${many ? "\n11. Keep the greeting, tone and sign-off similar, so all messages read as one shop." : ""}

# ${many ? "TEMPLATES" : "TEMPLATE"}
The current text of each one is between <<< and >>>.

${keys.map(one).join("\n\n")}

# WHAT I WANT
Language: English
Tone: friendly, polite and professional
Versions of each template: ${many ? 1 : 3}
Extra points to include: none

# OUTPUT
For each ${many ? "template give its name and key, then" : "version give"} the new text in its own code block, ready to paste into the app without the <<< and >>>, and how it looks with the example values.${keys.length > 9 ? "\nWork one group at a time. After each group, stop and wait for me to say \"next\"." : ""}
`;
}
