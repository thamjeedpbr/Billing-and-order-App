"use server";
import { revalidatePath } from "next/cache";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { saveTargetsSchema, saveTargetsTx, saveTimeTargetsSchema, saveTimeTargetsTx } from "@/lib/services/branch-targets";

export const saveBranchTargets = action({
  schema: saveTargetsSchema, permission: "location.targets",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((tx) => saveTargetsTx(tx, session, input));
    revalidatePath("/settings/locations/targets"); revalidatePath("/reports/branches");
    return r;
  },
});

/** How fast repairs should be, the same for every branch (it lives in the repair settings, so every screen reads it again). */
export const saveRepairTimeTargets = action({
  schema: saveTimeTargetsSchema, permission: "location.targets",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((tx) => saveTimeTargetsTx(tx, session, input));
    revalidatePath("/", "layout");
    return r;
  },
});
