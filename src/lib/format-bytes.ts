/** A byte count for people ("—" when unknown). Plain module: server pages and client components both import it. */
export const fmtBytes = (n: number | null) => n === null ? "—" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
