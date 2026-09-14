import { bigint, timestamp } from "drizzle-orm/pg-core";

// Money and quantities: numeric(18,4) everywhere (docs/03). Drizzle returns numeric as string; convert with decimal.js.
export const money = { precision: 18, scale: 4 } as const;
export const qty = { precision: 18, scale: 4 } as const;
export const pct = { precision: 7, scale: 4 } as const;

export const id = () => bigint("id", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey();
export const fk = (name: string) => bigint(name, { mode: "number" });

export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
};
export const softDelete = {
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
};
