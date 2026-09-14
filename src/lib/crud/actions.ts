"use server";
import { revalidatePath } from "next/cache";
import { getCrudConfig } from "./registry";
import { createSimple, updateSimple, deleteSimple } from "./simple";
import type { ActionResult } from "@/lib/validation/common";

export type FormState = ActionResult<{ id: number }> | null;

function formToObject(fd: FormData, cfgKey: string) {
  const cfg = getCrudConfig(cfgKey);
  const o: Record<string, unknown> = {};
  for (const f of cfg.fields) o[f.name] = f.type === "checkbox" ? fd.get(f.name) === "on" : (fd.get(f.name) ?? "");
  return o;
}

export async function saveSimpleAction(cfgKey: string, id: number | null, path: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const cfg = getCrudConfig(cfgKey);
  const input = formToObject(fd, cfgKey);
  const res = id ? await updateSimple(cfg, id, input) : await createSimple(cfg, input);
  if (res.ok) revalidatePath(path);
  return res;
}

export async function deleteSimpleAction(cfgKey: string, id: number, path: string): Promise<ActionResult<{ id: number }>> {
  const res = await deleteSimple(getCrudConfig(cfgKey), id);
  if (res.ok) revalidatePath(path);
  return res;
}
