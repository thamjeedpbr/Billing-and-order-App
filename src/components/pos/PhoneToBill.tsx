"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { onPhone } from "@/lib/phone-sale";

/**
 * The POS on a phone-size screen goes to New bill instead (lib/phone-sale.ts). The server already sends phones there by
 * their browser's name; this covers the rest. Looked at once, on opening: a PC window made narrow mid-sale keeps its cart.
 */
export function PhoneToBill({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!onPhone()) return;
    const t = setTimeout(() => setGone(true), 0);
    router.replace(href);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return gone ? null : children;
}
