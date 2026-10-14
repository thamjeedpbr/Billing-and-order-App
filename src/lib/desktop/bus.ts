import "server-only";
import { EventEmitter } from "node:events";

/**
 * Desktop app: the in-process stand-in for Supabase Realtime broadcast (lib/live.ts). One long-lived Node server, so
 * one emitter for the process — kept on globalThis because route bundles may load this module more than once.
 */
const g = globalThis as unknown as { __boLiveBus?: EventEmitter };
export const liveBus = (): EventEmitter => {
  if (!g.__boLiveBus) { g.__boLiveBus = new EventEmitter(); g.__boLiveBus.setMaxListeners(0); }
  return g.__boLiveBus;
};
