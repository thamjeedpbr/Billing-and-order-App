"use client";
import { printPage } from "@/lib/desktop";
import { PreviewSwitch, useAutoPrint, usePrintWait, WaitBar } from "@/components/print/auto-print";
/** Prints the page once it has loaded (unless "Show print preview" is on: then it waits for a tap on Print). */
export function AutoPrint() {
  const { wait, choosable } = usePrintWait();
  const go = () => void printPage();
  useAutoPrint(true, go, 400);
  if (wait === "frame") return null;
  const sw = choosable && <PreviewSwitch className="mt-1.5" />;
  if (wait === "window") return <><WaitBar go={go} />{sw}</>;
  return <><div className="no-print mt-3 flex justify-center gap-2 text-[12px]"><button onClick={() => printPage()} className="rounded border px-3 py-1">Print again</button><button onClick={() => window.close()} className="rounded border px-3 py-1">Close</button></div>{sw}</>;
}
