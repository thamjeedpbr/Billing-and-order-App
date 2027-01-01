"use client";
import type { ReactNode } from "react";
import { PhoneBar } from "./PhoneBar";
import { useBackTo, type BackTo } from "./SectionBack";

/** A list / settings / report page's phone bar: the same back rule as the desktop header's "‹ Settings" link. */
export function PhonePageBar({ title, sub, back, right }: { title: string; sub?: ReactNode; back?: BackTo | null; right?: ReactNode }) {
  const to = useBackTo(back);
  return <PhoneBar back={to ? to.href : null} title={title} sub={sub} right={right} />;
}
