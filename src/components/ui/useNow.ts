"use client";
import { useEffect, useState } from "react";

/** The current time as state, refreshed every `everyMs` — for "is this time already past?" checks in render (render must stay pure). */
export function useNow(everyMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t); }, [everyMs]);
  return now;
}
