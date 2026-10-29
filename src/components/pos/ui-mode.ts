export type PosUiMode = "classic" | "simple";
/** Per-device override of Settings → Business → Sell screen; set from the POS itself (More → screen), read by /pos. */
export const POS_UI_COOKIE = "pos_ui";
export function setDeviceUiMode(mode: PosUiMode | null) {
  try {
    document.cookie = mode ? `${POS_UI_COOKIE}=${mode}; path=/; max-age=31536000; samesite=lax` : `${POS_UI_COOKIE}=; path=/; max-age=0`;
  } catch {}
}
