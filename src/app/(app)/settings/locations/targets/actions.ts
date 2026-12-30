"use server";
import { revalidatePath } from "next/cache";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { saveTargetsSchema, saveTargetsTx } from "@/lib/services/branch-targets";

export const saveBranchTargets = action({
  schema: saveTargetsSchema, permission: "location.targets",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((tx) => saveTargetsTx(tx, session, input));
    revalidatePath("/settings/locations/targets"); revalidatePath("/reports/branches");
    return r;
  },
});
