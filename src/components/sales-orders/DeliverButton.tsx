"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { markDelivered } from "@/lib/services/sales-orders";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";

/** "Delivered" = handed to the customer; the order then leaves the active board. */
export function DeliverButton({ id, token, className = "!h-7 !px-2 !text-xs" }: { id: number; token: string; className?: string }) {
  const [pending, start] = useTransition(); const router = useRouter();
  return (
    <Button variant="money" className={className} disabled={pending} onClick={() => start(async () => {
      const r = await markDelivered({ id });
      if (r.ok) { toast(`Token #${token} delivered`); router.refresh(); } else toast(r.error.message, "error");
    })}>{pending ? "…" : "Delivered ✓"}</Button>
  );
}
