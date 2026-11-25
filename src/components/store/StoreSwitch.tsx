"use client";
import { Button } from "@/components/ui";
import { useConfirm } from "@/components/ui/useConfirm";
import { saveStoreSettingsAction } from "@/app/(app)/store/actions";
import type { StoreSettings } from "@/lib/store/rules";
import { useRun } from "./StoreUI";

/** Switch the store on / off from the overview (the same save as Store settings, with only `live` changed). */
export function StoreSwitch({ settings, small }: { settings: StoreSettings; small?: boolean }) {
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const flip = async () => {
    const live = !settings.live;
    if (!live && !(await ask({ title: "Switch the store off?", message: "Your website and app stop showing products straight away (live keys get \"store switched off\"). Test keys keep working.", confirmLabel: "Switch off" }))) return;
    await run(() => saveStoreSettingsAction({ ...settings, live }), live ? "The store is on" : "The store is off");
  };
  return <>
    <Button type="button" variant={settings.live ? "secondary" : "primary"} disabled={busy} onClick={flip} className={small ? "!h-8 !px-2.5 !text-[13px]" : undefined}>
      {settings.live ? "Switch the store off" : "Switch the store on"}
    </Button>
    {confirmDialog}
  </>;
}
