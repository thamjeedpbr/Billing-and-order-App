/**
 * Why a screen was refused, sent to the browser as the error's `digest`: production hides a server error's message,
 * the digest is the one thing it lets through (Next keeps one that is already set). Read by src/app/(app)/error.tsx.
 */
export const REFUSED = { permission: "REFUSED_PERMISSION", readOnly: "REFUSED_READ_ONLY" } as const;
