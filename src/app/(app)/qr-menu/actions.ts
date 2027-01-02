"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import { isDesktop } from "@/lib/runtime";
import { COLOR_KEYS, HEX, MAX_MENU_ITEMS, MAX_NOTE, MAX_SLIDES, type ColorKey } from "@/lib/qr-menu/rules";
import {
  addMenuItemsTx, addPictureTx, addTablesTx, deleteSlideTx, deleteTableTx, newTableCodeTx, previewDesign, removePictureTx, saveArrangementTx, saveDesignTx, saveLinkTx, saveMenuSettingsTx, saveSlideTx, saveTableTx,
  searchForMenu, setItemImageTx, setMenuIconTx, setOnMenuTx,
} from "@/lib/services/qr-menu";
import { qrOrderSchema } from "@/lib/qr-menu/order";
import { audienceSchema, OFFER_LIMITS } from "@/lib/qr-menu/offers";
import { deleteGuestTx } from "@/lib/services/push";
import { cancelOfferTx, countAudience, newOfferTx, sendOffer } from "@/lib/services/offers";
import type { Tx } from "@/lib/services/stock";

/** docs/41 — the QR menu screens' actions: Zod → permission (module `qr_menu`) → services/qr-menu.ts. Set up on the website only. */
const websiteOnly = () => { if (isDesktop()) throw new AppError("Set up the QR menu on the website."); };
async function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  websiteOnly();
  const r = await (await getDb()).transaction((tx) => fn(tx));
  revalidatePath("/qr-menu", "layout");
  return r;
}
const id = z.coerce.number().int().positive();
const ids = (max: number) => z.array(id).max(max);
const text = (max: number) => z.string().trim().max(max, `${max} letters at most`);
const day = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable());
const optId = z.preprocess((v) => (v === "" || v == null ? null : v), id.nullable());
const optCount = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number({ message: "A number" }).int("A whole number").min(0).max(9999).nullable());
const file = z.instanceof(File).nullable();

// ── Arrange menu ───────────────────────────────────────────────────────────────────────────────────────────────────

export const searchForMenuAction = action({
  schema: z.object({ search: z.string().max(100).default(""), categoryId: id.nullable().default(null) }), permission: "qr_menu.arrange",
  run: (input, session) => searchForMenu(session, input),
});
export const addMenuItemsAction = action({
  schema: z.object({ productIds: ids(MAX_MENU_ITEMS).default([]), categoryId: id.nullable().default(null) }), permission: "qr_menu.arrange",
  run: async (input, session) => ({ added: (await write((tx) => addMenuItemsTx(tx, session, input))).length }),
});
export const saveArrangementAction = action({
  schema: z.object({
    bar: z.enum(["top", "bottom"]), look: z.enum(["grid", "list"]), note: text(MAX_NOTE),
    sections: z.array(z.object({ key: z.string().max(40), on: z.boolean() })).max(20),
    categories: z.array(z.object({ id: z.number().int().min(0), title: text(60), on: z.boolean() })).max(500),
    items: z.array(z.object({ productId: id, title: text(80), description: text(300), on: z.boolean(), popular: z.boolean(), soldOut: z.boolean(), hidden: ids(200), sold: ids(200) })).max(MAX_MENU_ITEMS),
    removed: ids(MAX_MENU_ITEMS), slides: ids(MAX_SLIDES),
  }),
  permission: "qr_menu.arrange", run: (input, session) => write((tx) => saveArrangementTx(tx, session, input)),
});
export const setItemImageAction = action({
  schema: z.object({ productId: id, file }), permission: "qr_menu.arrange", run: ({ productId, file: f }, session) => write((tx) => setItemImageTx(tx, session, productId, f)),
});
export const saveSlideAction = action({
  schema: z.object({ id: id.nullable(), kind: z.enum(["slide", "banner"]), title: text(60), subtitle: text(100), linkType: z.enum(["none", "category", "product"]), linkId: optId, startsOn: day, endsOn: day, isActive: z.boolean(), file, noImage: z.boolean() }),
  permission: "qr_menu.arrange", run: (input, session) => write((tx) => saveSlideTx(tx, session, input)),
});
export const deleteSlideAction = action({ schema: z.object({ id }), permission: "qr_menu.arrange", run: (input, session) => write((tx) => deleteSlideTx(tx, session, input.id)) });

/** Products screen: ticked products on or off the public menu. Works on a shop PC too; the change travels. */
export const setOnMenuAction = action({
  schema: z.object({ productIds: ids(MAX_MENU_ITEMS).min(1), on: z.boolean() }), permission: "qr_menu.arrange",
  run: async ({ productIds, on }, session) => {
    const r = await (await getDb()).transaction((tx) => setOnMenuTx(tx, session, productIds, on));
    revalidatePath("/qr-menu", "layout");
    return r;
  },
});

// ── Menu design ────────────────────────────────────────────────────────────────────────────────────────────────────

const source = z.string().min(1, "Paste the design").max(200_000, "This is too long to be a design");
export const previewDesignAction = action({ schema: z.object({ source }), permission: "qr_menu.design", run: (input, session) => previewDesign(session, input.source) });
export const saveDesignAction = action({
  schema: z.object({
    colors: z.object(Object.fromEntries(COLOR_KEYS.map((k) => [k, z.string().regex(HEX, "A colour like #1A5FE0")])) as Record<ColorKey, z.ZodString>),
    choice: z.discriminatedUnion("use", [z.object({ use: z.enum(["keep", "standard"]) }), z.object({ use: z.literal("saved"), id }), z.object({ use: z.literal("source"), source })]),
  }),
  permission: "qr_menu.design", run: ({ colors, choice }, session) => write((tx) => saveDesignTx(tx, session, choice, colors)),
});
export const addPictureAction = action({
  schema: z.object({ name: z.string().trim().toLowerCase().min(1, "Type a name").max(30, "30 letters at most"), file: z.instanceof(File) }), permission: "qr_menu.design",
  run: (input, session) => write((tx) => addPictureTx(tx, session, input.name, input.file)),
});
export const removePictureAction = action({ schema: z.object({ name: z.string().max(30) }), permission: "qr_menu.design", run: (input, session) => write((tx) => removePictureTx(tx, session, input.name)) });

// ── Tables and codes ───────────────────────────────────────────────────────────────────────────────────────────────

const kind = z.enum(["table", "area"]);
export const addTablesAction = action({
  schema: z.object({ kind, locationId: id, name: text(40), from: optCount, to: optCount }), permission: "qr_menu.tables", run: (input, session) => write((tx) => addTablesTx(tx, session, input)),
});
export const saveTableAction = action({
  schema: z.object({ id, name: text(40).min(1, "Type a name"), kind, enabled: z.boolean() }), permission: "qr_menu.tables", run: (input, session) => write((tx) => saveTableTx(tx, session, input)),
});
export const saveLinkAction = action({
  schema: z.object({ id: id.nullable(), name: text(40).min(1, "Type a name"), locationId: id, priceGroupId: optId, agentId: optId, enabled: z.boolean() }), permission: "qr_menu.tables", run: (input, session) => write((tx) => saveLinkTx(tx, session, input)),
});
export const newTableCodeAction = action({ schema: z.object({ id }), permission: "qr_menu.tables", run: (input, session) => write((tx) => newTableCodeTx(tx, session, input.id)) });
export const deleteTableAction = action({ schema: z.object({ id }), permission: "qr_menu.tables", run: (input, session) => write((tx) => deleteTableTx(tx, session, input.id)) });

// ── Settings ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const saveMenuSettingsAction = action({
  schema: z.object({ shopName: text(60), tagline: text(80), install: z.boolean(), order: qrOrderSchema }), permission: "qr_menu.settings",
  run: async (input, session) => { await write((tx) => saveMenuSettingsTx(tx, session, input)); return {}; },
});
export const setMenuIconAction = action({ schema: z.object({ file }), permission: "qr_menu.settings", run: (input, session) => write((tx) => setMenuIconTx(tx, session, input.file)) });

// ── Guests ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const deleteGuestAction = action({ schema: z.object({ id }), permission: "qr_menu.guests", run: async (input, session) => { await write((tx) => deleteGuestTx(tx, session, input.id)); return {}; } });

// ── Offers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const countAudienceAction = action({ schema: audienceSchema, permission: "qr_menu.offers", run: async (input, session) => ({ guests: await countAudience(session, input) }) });
export const newOfferAction = action({
  schema: z.object({
    title: text(OFFER_LIMITS.title).min(1, "Type a title"), body: text(OFFER_LIMITS.body).min(1, "Type the message"), audience: audienceSchema,
    sendAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Pick a date and time").nullable(), file,
  }),
  permission: "qr_menu.offers",
  run: async (input, session) => {
    const r = await write((tx) => newOfferTx(tx, session, input));
    // not waited for: its job finishes whatever this doesn't
    if (r.now) void sendOffer(session.business!.id, r.id).catch((e) => console.error("offer", e instanceof Error ? e.message : e));
    return { now: r.now };
  },
});
export const cancelOfferAction = action({ schema: z.object({ id }), permission: "qr_menu.offers", run: async (input, session) => { await write((tx) => cancelOfferTx(tx, session, input.id)); return {}; } });
