"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, AppError } from "@/lib/actions";
import { isDesktop } from "@/lib/runtime";
import { setProductPicture } from "@/lib/services/product-picture";

/** Edit product › Picture: saved at once, apart from the rest of the form (services/product-picture.ts). Website only. */
export const setProductPictureAction = action({
  schema: z.object({ productId: z.coerce.number().int().positive(), file: z.instanceof(File).nullable() }), permission: "product.update",
  run: async ({ productId, file }, session) => {
    if (isDesktop()) throw new AppError("Add pictures on the website.");
    const r = await setProductPicture(session, productId, file);
    revalidatePath("/products"); revalidatePath(`/products/${productId}`);
    return r;
  },
});
