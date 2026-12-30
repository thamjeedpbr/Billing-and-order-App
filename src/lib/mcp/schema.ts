import { z, type ZodType } from "zod";
import type { JsonSchema } from "./protocol";

/**
 * Zod → the JSON Schema a client shows the model: input side, no $schema line. A field the schema accepts when it is
 * left out is never listed as required: Zod marks every preprocessed field ("" → null) required on the input side, and
 * an assistant would then ask the user for a credit limit or a customer code before adding a customer.
 */
export function jsonSchema(schema: ZodType): JsonSchema {
  const j = z.toJSONSchema(schema, {
    target: "draft-7", io: "input", unrepresentable: "any",
    override: ({ zodSchema, jsonSchema: out }) => {
      const shape = (zodSchema as unknown as { _zod: { def: { type: string; shape?: Record<string, ZodType> } } })._zod.def;
      if (shape.type !== "object" || !shape.shape || !Array.isArray(out.required)) return;
      const needed = out.required.filter((k) => { const f = shape.shape![k]; return !f || !f.safeParse(undefined).success; });
      if (needed.length) out.required = needed; else delete out.required;
    },
  }) as JsonSchema;
  delete j.$schema;
  return j;
}

/** Fields in `input` that the schema doesn't have ("items", "lines.0.price"): a guessed name would otherwise vanish without a word. */
export function strayFields(schema: unknown, input: unknown, at = ""): string[] {
  const j = (schema ?? {}) as { properties?: Record<string, unknown>; additionalProperties?: unknown; items?: unknown; anyOf?: unknown[] };
  if (j.anyOf) {
    const fits = j.anyOf.map((x) => x as typeof j).filter((x) => (Array.isArray(input) ? !!x.items : !!x.properties));
    return fits.length === 1 ? strayFields(fits[0], input, at) : [];
  }
  if (Array.isArray(input)) return j.items && !Array.isArray(j.items) ? input.flatMap((x, i) => strayFields(j.items, x, `${at}${i}.`)) : [];
  if (!input || typeof input !== "object" || !j.properties) return [];
  const open = !!j.additionalProperties;
  return Object.entries(input).flatMap(([k, v]) => (j.properties![k] ? strayFields(j.properties![k], v, `${at}${k}.`) : open ? [] : [at + k]));
}
