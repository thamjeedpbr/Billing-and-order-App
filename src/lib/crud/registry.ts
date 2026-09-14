import type { SimpleCrudConfig } from "./simple";
import * as configs from "./configs";

const all: SimpleCrudConfig[] = Object.values(configs);
const byKey = new Map(all.map((c) => [c.key, c]));
export function getCrudConfig(key: string): SimpleCrudConfig {
  const c = byKey.get(key);
  if (!c) throw new Error(`Unknown CRUD config: ${key}`);
  return c;
}
export const crudKeys = [...byKey.keys()];
