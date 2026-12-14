"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getParkedSalesAction } from "@/lib/services/sales";
import { poll } from "@/lib/poll";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useCoalesced, useLiveUpdates } from "@/lib/live-client";
import { playChime } from "@/lib/pos-sounds";
import type { LiveChannel } from "@/lib/live";
import type { Parked, Pending } from "./types";

/**
 * Parked bills and pending kitchen orders for this location: the server-rendered lists, refreshed on demand and
 * on the location's live ping, with a toast the first time a token turns ready.
 */
export function useOrdersLive({ locationId, parked, pendingOrders, liveTopic, sym }: { locationId: number; parked: Parked; pendingOrders: Pending; liveTopic: LiveChannel; sym: string }) {
  const [parkedOverride, setParkedOverride] = useState<{ forParked: Parked; current: Parked } | null>(null);
  const parkedList = parkedOverride && parkedOverride.forParked === parked ? parkedOverride.current : parked;

  const [ordersOverride, setOrdersOverride] = useState<{ forOrders: Pending; current: Pending } | null>(null);
  const ordersList = ordersOverride && ordersOverride.forOrders === pendingOrders ? ordersOverride.current : pendingOrders;

  const refreshParked = useCallback(async () => {
    try {
      const fresh = await getParkedSalesAction(locationId);
      setParkedOverride({ forParked: parked, current: fresh });
    } catch {
      // ignore
    }
  }, [locationId, parked]);

  const refreshOrders = useCoalesced(async () => {
    try {
      const fresh = await poll<Pending>("orders", { locationId }); // a GET: never holds up a Bill (lib/poll.ts)
      setOrdersOverride({ forOrders: pendingOrders, current: fresh });
    } catch {
      // ignore
    }
  });

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshParked(), refreshOrders()]);
  }, [refreshParked, refreshOrders]);

  // Keep the pending-orders panel live: poll every 5 s while the tab is visible and tell the cashier when the
  // kitchen finishes an order (kitchen-orders.md §5 — no Realtime yet, polling like the KDS).
  // Orders list refreshes when the kitchen / another counter changes something at this location (live ping).
  useLiveUpdates(liveTopic, () => void refreshOrders());
  const readyTokens = useRef<Set<number>>(new Set(pendingOrders.filter((p) => p.status === "ready" || p.kitchenStatus === "ready").map((p) => p.id)));
  useEffect(() => {
    for (const p of ordersList) {
      if ((p.status === "ready" || p.kitchenStatus === "ready") && !readyTokens.current.has(p.id)) { readyTokens.current.add(p.id); playChime(); const owed = Math.max(Number(p.grandTotal) - Number(p.paidTotal), 0); toast(`Token #${p.tokenNo ?? p.id} is ready — ${owed > 0.005 ? `${fmt(owed.toFixed(2), sym)} to collect` : "already paid"}`); }
    }
  }, [ordersList, sym]);

  return { parkedList, ordersList, refreshParked, refreshOrders, refreshAll, setOrdersOverride };
}
