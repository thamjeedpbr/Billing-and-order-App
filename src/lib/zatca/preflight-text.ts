/** The start of ZATCA's pre-flight message (services/zatca.ts assertZatcaReady), shared with client screens. */
export const PREFLIGHT_PREFIX = "Can't make this tax invoice yet";
export const isZatcaPreflight = (message: string | null | undefined) => !!message && message.startsWith(PREFLIGHT_PREFIX);
