"use client";
import { showPhone } from "@/lib/phone-core";
import { useBusinessCountry } from "./CountryContext";

/** A stored phone number as shown on screen, with the business's +code (docs/06 §17). Server pages use showPhone(). */
export function PhoneText({ value, fallback = null }: { value: string | null | undefined; fallback?: React.ReactNode }) {
  const c = useBusinessCountry();
  const v = showPhone(value, c);
  return <>{v || fallback}</>;
}

/** The same as a hook, for template strings in client components. */
export function useShowPhone() {
  const c = useBusinessCountry();
  return (value: string | null | undefined) => showPhone(value, c);
}
