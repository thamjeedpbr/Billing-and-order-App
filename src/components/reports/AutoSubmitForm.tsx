"use client";
import type { ComponentProps } from "react";

/** A filter form that applies a select as soon as it changes (dates and search still wait for Show / Enter). */
export function AutoSubmitForm(p: ComponentProps<"form">) {
  return <form {...p} onChange={(e) => { if ((e.target as HTMLElement).tagName === "SELECT") e.currentTarget.requestSubmit(); }} />;
}
