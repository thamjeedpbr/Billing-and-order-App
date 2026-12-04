import { z } from "zod";

export const idSchema = z.coerce.number().int().positive();
export const moneySchema = z.coerce.number().finite();
export const qtySchema = z.coerce.number().finite().positive();

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: { code: "VALIDATION" | "FORBIDDEN" | "UNAUTHENTICATED" | "NOT_FOUND" | "CONFLICT" | "STOCK" | "CREDIT_LIMIT" | "KITCHEN_PENDING" | "ZATCA" | "INTERNAL"; message: string; fieldErrors?: Record<string, string[]> } };
