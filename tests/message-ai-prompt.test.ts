import { describe, it, expect } from "vitest";
import { MESSAGES, MESSAGE_KEYS, sampleVars, type MessageKey } from "../src/lib/message-templates";
import { messageAiPrompt } from "../src/lib/message-ai-prompt";

const samples = (k: MessageKey) => sampleVars(k, (n) => `₹${n}`, { shop: "City" });
const std = (k: MessageKey) => MESSAGES[k].text;
const wordsOf = (p: string) => [...p.matchAll(/^- \{(\w+)\} = /gm)].map((m) => m[1]!);

describe("Copy for AI", () => {
  it("explains every word a standard text uses, and names the one it can't do without", () => {
    for (const k of MESSAGE_KEYS) {
      const p = messageAiPrompt([k], std, samples), d = MESSAGES[k];
      expect(p).toContain(`Key: ${k}\n`);
      expect(p).toContain(`<<<\n${d.text}\n>>>`);
      for (const [, w] of d.text.matchAll(/\{(\w+)\}/g)) expect(wordsOf(p), k).toContain(w);
      if (d.need) { expect(p).toContain(`MUST contain: {${d.need}}`); expect(wordsOf(p)).toContain(d.need); }
      // a word named in a note is one this message can fill in
      for (const [, w] of (/^Note: (.*)$/m.exec(p)?.[1] ?? "").matchAll(/\{(\w+)\}/g)) expect(wordsOf(p), k).toContain(w);
      expect(p).not.toContain("undefined");
    }
  });

  it("uses the shop's own wording, and still explains a word the screen no longer offers", () => {
    const p = messageAiPrompt(["repair.received"], () => "Hi {customer}, bill {total}, till {warranty_until}", samples);
    expect(p).toContain("<<<\nHi {customer}, bill {total}, till {warranty_until}\n>>>");
    expect(wordsOf(p)).toEqual(expect.arrayContaining(["total", "warranty_until"]));
    expect(wordsOf(messageAiPrompt(["repair.received"], std, samples))).not.toContain("total");
  });

  it("puts all of them in one text, in order", () => {
    const p = messageAiPrompt(MESSAGE_KEYS, std, samples);
    expect([...p.matchAll(/^Key: (.+)$/gm)].map((m) => m[1])).toEqual([...MESSAGE_KEYS]);
    expect(p).toContain("There are 29 templates");
    expect(p).toContain('- {dueLine} = Balance, if due (the balance, only when something is due) [JOIN]; example: " — balance due ₹1500"');
  });
});
