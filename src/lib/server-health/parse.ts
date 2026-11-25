/**
 * Super admin › Server (services/server-health.ts): pure readers of what Linux exposes in /proc and /sys/fs/cgroup.
 * No I/O here, so they can be tested with sample text.
 */

/** The `cpu` line of /proc/stat: jiffies spent in each state since boot. */
export type CpuTimes = { busy: number; idle: number; iowait: number; steal: number; total: number };

export function parseProcStat(text: string): CpuTimes | null {
  const line = text.split("\n").find((l) => /^cpu\s/.test(l));
  if (!line) return null;
  // user nice system idle iowait irq softirq steal guest guest_nice (guest time is already inside user/nice)
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = line.trim().split(/\s+/).slice(1).map(Number);
  const busy = user + nice + system + irq + softirq;
  return { busy, idle, iowait, steal, total: busy + idle + iowait + steal };
}

/** Two samples → shares of the interval (0–1): busy (user+system), waiting on disk, stolen by the VPS host. */
export function cpuShare(a: CpuTimes, b: CpuTimes): { busy: number; iowait: number; steal: number } {
  const dt = b.total - a.total;
  if (dt <= 0) return { busy: 0, iowait: 0, steal: 0 };
  const share = (x: number) => Math.min(1, Math.max(0, x / dt));
  return { busy: share(b.busy - a.busy), iowait: share(b.iowait - a.iowait), steal: share(b.steal - a.steal) };
}

/** /proc/meminfo → bytes. `available` is what new programs can get without swapping (MemAvailable), not just "free". */
export function parseMeminfo(text: string): { total: number; available: number; free: number; swapTotal: number; swapFree: number } | null {
  const kb: Record<string, number> = {};
  for (const l of text.split("\n")) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(l);
    if (m) kb[m[1]!] = Number(m[2]) * 1024;
  }
  if (!kb.MemTotal) return null;
  return { total: kb.MemTotal, available: kb.MemAvailable ?? kb.MemFree ?? 0, free: kb.MemFree ?? 0, swapTotal: kb.SwapTotal ?? 0, swapFree: kb.SwapFree ?? 0 };
}

/** Real disks from /proc/mounts: one row per device (bind mounts and pseudo file systems left out). */
const DISK_FS = new Set(["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "jfs", "reiserfs", "vfat", "exfat", "ntfs", "ntfs3", "apfs", "hfs"]);
export function parseMounts(text: string): Array<{ device: string; mount: string; type: string }> {
  const seen = new Set<string>();
  const out: Array<{ device: string; mount: string; type: string }> = [];
  for (const l of text.split("\n")) {
    const [device, rawMount, type] = l.split(" ");
    if (!device || !rawMount || !type || !DISK_FS.has(type) || seen.has(device)) continue;
    // /proc/mounts escapes spaces and the like as octal (\040)
    const mount = rawMount.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));
    if (mount.startsWith("/snap/") || mount.startsWith("/boot/efi")) continue;
    seen.add(device);
    out.push({ device, mount, type });
  }
  return out.sort((a, b) => a.mount.localeCompare(b.mount));
}

/** cgroup v2 `memory.max` / `cpu.max`: "max" means no limit. */
export function parseMemoryMax(text: string | null): number | null {
  const t = text?.trim();
  return !t || t === "max" ? null : Number(t) || null;
}
/** `cpu.max` "100000 100000" → 1 core; "max 100000" → no limit. */
export function parseCpuMax(text: string | null): number | null {
  const [quota, period] = (text ?? "").trim().split(/\s+/);
  if (!quota || quota === "max" || !period) return null;
  const cores = Number(quota) / Number(period);
  return Number.isFinite(cores) && cores > 0 ? cores : null;
}
/** `cpu.stat` → microseconds of CPU used since the cgroup started. */
export function parseCpuStatUsage(text: string | null): number | null {
  const m = /^usage_usec\s+(\d+)/m.exec(text ?? "");
  return m ? Number(m[1]) : null;
}

/** /proc/<pid>/stat field 22 (starttime, in clock ticks since boot). The name (field 2) may hold spaces and brackets. */
export function procStartTicks(text: string): number | null {
  const rest = text.slice(text.lastIndexOf(")") + 2).split(" ");
  // rest[0] is field 3 (state), so field 22 is rest[19]
  const v = Number(rest[19]);
  return Number.isFinite(v) ? v : null;
}
