"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action } from "@/lib/actions";

/** Settings › Devices (docs/19 §9): the business owner removes a lost or replaced PC to free its slot. */
export const removeMyDevice = action({
  schema: z.object({ deviceId: z.coerce.number().int() }), permission: "settings.business",
  run: async ({ deviceId }, session) => {
    const { revokeDevice } = await import("./licensing");
    await revokeDevice(session.business!.id, deviceId, session.user.id);
    revalidatePath("/settings/devices");
    return { ok: true };
  },
});
