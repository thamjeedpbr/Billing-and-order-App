import { fmt } from "@/components/documents/money";

/**
 * The business's money format; "—" for nothing. A plain module (not "use client") so server pages such as the
 * Online store overview can call it too.
 */
export const showMoney = (sym: string, v: string | null | undefined) => (v == null || v === "" ? "—" : fmt(v, sym));
