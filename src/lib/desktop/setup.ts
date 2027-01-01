import "server-only";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { provisionBusiness } from "@/lib/services/provision";
import { hashSecret, issueSessionToken, SESSION_COOKIE, SESSION_HOURS } from "./local-auth";
import { desktopNeedsSetup } from "./login";
import { countryById, DEFAULT_COUNTRY, newBusinessFields } from "@/lib/countries";
import { logEvent } from "@/lib/db/log";

/**
 * First run of the desktop app (docs/18 §0 setup A): create the business, its first shop and the owner on this PC's
 * own database, then sign the owner in. Refused once any user exists — it can never reset an install.
 */
export const setupSchema = z.object({
  businessName: z.string().trim().min(2, "Enter the business name"),
  shopName: z.string().trim().min(2, "Enter the shop name"),
  // docs/03 §2a: fills currency, time zone and the phone rules
  countryId: z.coerce.number().int().positive().default(DEFAULT_COUNTRY.id).refine((v) => !!countryById(v), "Pick a country"),
  state: z.string().trim().min(2).default("Kerala"),
  stateCode: z.string().trim().regex(/^\d{2}$/, "Two digits, e.g. 32").default("32"),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9A-Z]{15}$/, "15 characters").nullable().default(null),
  firstName: z.string().trim().min(1, "Enter your name"),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  username: z.string().trim().toLowerCase().min(2).regex(/^[a-z0-9._-]+$/, "Letters, numbers, . _ - only"),
  password: z.string().min(8, "At least 8 characters"),
  pin: z.string().regex(/^\d{4,8}$/, "4 to 8 digits"),
});
export type SetupInput = z.infer<typeof setupSchema>;

/** This PC's node code (docs/18 §3): setup A's hub is S1; registering with the cloud later keeps it. */
export const FIRST_NODE = "S1";

/** What a new business on this PC is made from: the setup form (setup A) or the details registered in Super admin (V2). */
export type NewLocalBusiness = {
  businessName: string; shopName: string; countryId: number; state: string | null; stateCode: string | null; taxNumber: string | null;
  firstName: string; email: string; username: string; password: string; pin: string;
  shopType?: string; address?: string | null; phone?: string | null;
  /** docs/39 §12.6: the registered details' version this PC was built from (then read-only here) */
  registeredV?: number;
};

export const createLocalBusiness = (input: SetupInput) => createBusinessOnPc({ ...input, taxNumber: input.gstin });

export async function createBusinessOnPc(input: NewLocalBusiness) {
  if (!(await desktopNeedsSetup())) throw new Error("This PC is already set up");
  const db = await getDb();
  const [passwordHash, pinHash] = await Promise.all([hashSecret(input.password), hashSecret(input.pin)]);
  const authUserId = crypto.randomUUID();
  const country = countryById(input.countryId) ?? DEFAULT_COUNTRY;
  const india = country.code === "IN";
  const registered = input.registeredV != null;
  await db.transaction(async (tx) => {
    const [b] = await tx.insert(s.businesses).values({
      name: input.businessName, ...newBusinessFields(country), taxNumber1: input.taxNumber, ...(input.shopType ? { shopType: input.shopType } : {}),
      enabledModules: { kitchen: true, printer: true, delivery: true, manufacturing: false, lanes: false, commissions: false },
      settings: { setup: "offline_hub", node: { code: FIRST_NODE }, pos: { allow_overselling: true, require_register: true } },
    }).returning();
    const [loc] = await tx.insert(s.locations).values({ businessId: b!.id, code: input.shopName.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase() || "SHOP", name: input.shopName,
      addressLine1: input.address ?? null, mobile: input.phone ?? null, state: india ? input.state : null, stateCode: india ? input.stateCode : null, country: country.code }).returning();
    if (registered) {
      await tx.update(s.businesses).set({ settings: { ...(b!.settings as Record<string, unknown>), registeredV: input.registeredV, registeredLocationId: loc!.id } }).where(eq(s.businesses.id, b!.id));
    }
    await provisionBusiness(tx as never, b!.id, { nodeCode: FIRST_NODE });
    const [u] = await tx.insert(s.users).values({ authUserId, businessId: b!.id, username: input.username, email: input.email, firstName: input.firstName, defaultLocationId: loc!.id, passwordHash, servicePinHash: pinHash }).returning();
    const admin = await tx.query.roles.findFirst({ where: (r, { and, eq: e }) => and(e(r.businessId, b!.id), e(r.isSystem, true)) });
    await tx.insert(s.userRoles).values({ userId: u!.id, roleId: admin!.id });
    await tx.insert(s.userLocations).values({ userId: u!.id, locationId: loc!.id });
    await logEvent(tx, { businessId: b!.id, userId: u!.id, entity: "business", entityId: b!.id, action: "created", changes: { setup: "offline_hub", node: FIRST_NODE, ...(registered ? { registeredV: input.registeredV } : {}) } });
  });
  (await cookies()).set(SESSION_COOKIE, await issueSessionToken(authUserId), { httpOnly: true, sameSite: "lax", path: "/", maxAge: SESSION_HOURS * 3600 });
  await db.update(s.users).set({ lastLoginAt: new Date() }).where(eq(s.users.authUserId, authUserId));
}
