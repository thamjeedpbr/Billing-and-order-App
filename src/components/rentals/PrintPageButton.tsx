"use client";
import { Button } from "@/components/ui";
import { printPage } from "@/lib/desktop";

/** Prints the page as it is (the app chrome hides itself on paper). */
export function PrintPageButton({ label = "Print" }: { label?: string }) {
  return <Button type="button" variant="ghost" className="print:hidden" onClick={() => void printPage()}>{label}</Button>;
}
