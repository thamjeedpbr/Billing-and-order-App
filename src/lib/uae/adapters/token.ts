/**
 * Where an adapter keeps a sign-in token that lives longer than one request (A-Cube's 24 h JWT). The service layer backs
 * it with the account row (access_token_sealed + token_expires_at, sealed); tests back it with a plain object.
 * Never a module-level variable: Workers isolates are shared between requests.
 */
export type TokenStore = {
  get(): { value: string; expiresAt: Date } | null;
  save(value: string, expiresAt: Date): Promise<void>;
  clear(): Promise<void>;
};

/** In memory, for tests and one-off calls. */
export function memoryTokenStore(start?: { value: string; expiresAt: Date } | null): TokenStore & { current: { value: string; expiresAt: Date } | null } {
  const s = {
    current: start ?? null,
    get: () => s.current,
    save: async (value: string, expiresAt: Date) => { s.current = { value, expiresAt }; },
    clear: async () => { s.current = null; },
  };
  return s;
}
