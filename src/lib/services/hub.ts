"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, AppError } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { actorName } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";

/** Settings › Shop PC › Devices (docs/18 §7h): the owner approves, turns off, turns back on, renames or removes a device. */
const PERM = "settings.shop_pc";
const PAGE = "/settings/shop-pc";

async function onHub() {
  if (!isDesktop()) throw new AppError("Only on the shop PC (the desktop app).");
  return (await getDb()).$client;
}

export const changeHubDevice = action({
  schema: z.discriminatedUnion("op", [
    z.object({ op: z.literal("approve"), id: z.coerce.number().int() }),
    z.object({ op: z.literal("on"), id: z.coerce.number().int() }),
    z.object({ op: z.literal("off"), id: z.coerce.number().int(), reason: z.string().trim().max(120).optional() }),
    z.object({ op: z.literal("rename"), id: z.coerce.number().int(), name: z.string().trim().min(1, "Type a name").max(40) }),
    z.object({ op: z.literal("remove"), id: z.coerce.number().int() }),
  ]),
  permission: PERM,
  run: async (input, session) => {
    const sql = await onHub();
    const { changeDevice } = await import("@/lib/desktop/hub");
    await changeDevice(sql, session.business!.id, input.id, input.op === "off" ? { op: "off", reason: input.reason || null, by: actorName(session) }
      : input.op === "rename" ? { op: "rename", name: input.name } : { op: input.op });
    revalidatePath(PAGE);
    return { ok: true };
  },
});

export const setHubApproval = action({
  schema: z.object({ mode: z.enum(["auto", "ask"]) }),
  permission: PERM,
  run: async ({ mode }) => {
    const sql = await onHub();
    const { setApprovalMode } = await import("@/lib/desktop/hub");
    await setApprovalMode(sql, mode);
    revalidatePath(PAGE);
    return { ok: true };
  },
});
