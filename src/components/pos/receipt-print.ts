"use client";
import { createContext, useContext, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import { isAndroidApp, isDesktopApp } from "@/lib/desktop";
import { openSalePrint } from "@/lib/print-sale";

/**
 * "Print the receipt" on this device (device-prefs `print`, on unless switched off): after a bill is made at the
 * counter its receipt prints by itself, and the buttons say "& print" only while that is true.
 */
const ReceiptPrintContext = createContext(true);
export const ReceiptPrintProvider = ReceiptPrintContext.Provider;
export const useReceiptPrint = () => useContext(ReceiptPrintContext);

const never = () => () => {};
/**
 * Can this device print a receipt without leaving the counter? Not the Android app: it has one screen, so opening the
 * receipt would replace the "give back" screen. There the receipt stays a tap on Print, and nothing promises more.
 */
export const useCanAutoPrint = () => useSyncExternalStore(never, () => !isAndroidApp(), () => true);

const FRAME_ID = "receipt-print-frame";
/**
 * Print the bill's receipt (print/doc/sale/[id], which prints itself on load) without taking the cashier off the counter:
 * - the desktop app: its own window, straight to the receipt printer, and it closes itself;
 * - a browser: a hidden frame on this page, so there is no extra window and nothing for a pop-up blocker to stop.
 */
export function printReceipt(id: number, blockedMessage: string) {
  if (isAndroidApp()) return;
  if (isDesktopApp()) { if (!openSalePrint(id, "receipt", false, true)) toast(blockedMessage, "info"); return; }
  document.getElementById(FRAME_ID)?.remove();
  const f = document.createElement("iframe");
  f.id = FRAME_ID;
  f.title = "Receipt";
  f.setAttribute("aria-hidden", "true");
  f.tabIndex = -1;
  f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  f.src = `/print/doc/sale/${id}`;
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 120_000); // long after the print dialog is done with it
}
