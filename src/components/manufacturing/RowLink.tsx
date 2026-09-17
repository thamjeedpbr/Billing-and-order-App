import Link from "next/link";
import type { ComponentProps } from "react";
export function RowLink(p: ComponentProps<typeof Link>) { return <Link prefetch={false} {...p} />; }
