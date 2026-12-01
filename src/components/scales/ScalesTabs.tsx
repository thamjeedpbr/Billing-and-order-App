import { LinkTabs } from "@/components/ui";

/** docs/35 — the tabs across the Weighing scales area. */
const TABS = [
  { value: "overview", label: "Overview", href: "/scales" },
  { value: "items", label: "Scale items", href: "/scales/items" },
  { value: "devices", label: "Scales & connections", href: "/scales/devices" },
  { value: "log", label: "Send log", href: "/scales/log" },
  { value: "settings", label: "Settings", href: "/scales/settings" },
] as const;
export type ScalesTab = (typeof TABS)[number]["value"];

export function ScalesTabs({ value, canManage }: { value: ScalesTab; canManage: boolean }) {
  const tabs = TABS.filter((t) => canManage || t.value !== "settings");
  return <LinkTabs label="Weighing scales" value={value} tabs={tabs.map((t) => ({ value: t.value, label: t.label }))} href={(v) => TABS.find((t) => t.value === v)!.href} />;
}
