/**
 * The built-in templates (docs/33 §4). P0 ships the two standard ones; the country templates and the per-company
 * choice (print_assignments) come in P1–P2. The key is what a company will pick in Settings › Print templates.
 */
import type { Paper } from "@/lib/print/doc";
import { A4Standard } from "./a4-standard";
import { T80Standard } from "./t80-standard";

export const TEMPLATES = {
  "a4.standard": { name: "Standard", paper: "a4", Component: A4Standard },
  "t80.standard": { name: "Standard 80 mm", paper: "thermal", Component: T80Standard },
} as const satisfies Record<string, { name: string; paper: Paper; Component: unknown }>;

export type TemplateKey = keyof typeof TEMPLATES;

/** The template a document prints with on a paper. P0: always the standard one. */
export function templateFor(paper: Paper): TemplateKey {
  return paper === "a4" ? "a4.standard" : "t80.standard";
}
