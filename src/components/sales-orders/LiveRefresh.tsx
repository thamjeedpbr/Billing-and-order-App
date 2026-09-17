"use client";
import { useRouter } from "next/navigation";
import { useLiveUpdates } from "@/lib/live-client";
import type { LiveChannel } from "@/lib/live";

/** Re-renders the server page when an order at this location changes (orders board). */
export function LiveRefresh({ topics }: { topics: LiveChannel[] }) {
  const router = useRouter();
  return <>{topics.map((t) => <Topic key={t.topic} topic={t} onChange={() => router.refresh()} />)}</>;
}

function Topic({ topic, onChange }: { topic: LiveChannel; onChange: () => void }) {
  useLiveUpdates(topic, onChange, 60000);
  return null;
}
