"use server";
import { revalidatePath } from "next/cache";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { addBranchAccountSchema, addBranchAccountTx, saveBranchAccountsSchema, saveBranchAccountsTx } from "@/lib/services/branch-accounts";

export const saveBranchAccounts = action({
  schema: saveBranchAccountsSchema, permission: "account.methods.manage",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((tx) => saveBranchAccountsTx(tx, session, input));
    revalidatePath("/", "layout"); // every payment screen offers the branch's choices
    return r;
  },
});

export const addBranchAccount = action({
  schema: addBranchAccountSchema, permission: "account.create",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((tx) => addBranchAccountTx(tx, session, input));
    revalidatePath("/payments/accounts");
    return r;
  },
});
