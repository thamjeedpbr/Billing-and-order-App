import { describe, expect, it } from "vitest";
import { cpuShare, parseCpuMax, parseCpuStatUsage, parseMeminfo, parseMemoryMax, parseMounts, parseProcStat, procStartTicks } from "@/lib/server-health/parse";

describe("server health parsers (Super admin › Server)", () => {
  it("reads /proc/stat and turns two samples into CPU shares", () => {
    const a = parseProcStat("cpu  100 0 50 800 20 0 0 30 0 0\ncpu0 1 2 3 4\nbtime 1700000000\n")!;
    expect(a).toEqual({ busy: 150, idle: 800, iowait: 20, steal: 30, total: 1000 });
    const b = parseProcStat("cpu  160 0 70 890 30 5 5 40 0 0\n")!;
    // Δtotal 200: busy 90, iowait 10, steal 10
    const s = cpuShare(a, b);
    expect(s.busy).toBeCloseTo(0.45);
    expect(s.iowait).toBeCloseTo(0.05);
    expect(s.steal).toBeCloseTo(0.05);
    expect(cpuShare(b, b)).toEqual({ busy: 0, iowait: 0, steal: 0 });
    expect(parseProcStat("nothing here")).toBeNull();
  });

  it("reads /proc/meminfo in bytes, MemAvailable as free", () => {
    const m = parseMeminfo("MemTotal:        4000000 kB\nMemFree:          200000 kB\nMemAvailable:    1500000 kB\nSwapTotal:       1000000 kB\nSwapFree:         900000 kB\n")!;
    expect(m.total).toBe(4000000 * 1024);
    expect(m.available).toBe(1500000 * 1024);
    expect(m.swapTotal - m.swapFree).toBe(100000 * 1024);
    expect(parseMeminfo("")).toBeNull();
  });

  it("keeps one row per real disk from /proc/mounts", () => {
    const rows = parseMounts([
      "/dev/vda1 / ext4 rw,relatime 0 0",
      "proc /proc proc rw 0 0",
      "tmpfs /run tmpfs rw 0 0",
      "/dev/vda1 /var/www/billing/shared ext4 rw 0 0", // bind mount of the same device
      "/dev/vdb1 /mnt/data\\040disk xfs rw 0 0",
      "/dev/loop3 /snap/core/1 squashfs ro 0 0",
      "/dev/vda15 /boot/efi vfat rw 0 0",
    ].join("\n"));
    expect(rows).toEqual([{ device: "/dev/vda1", mount: "/", type: "ext4" }, { device: "/dev/vdb1", mount: "/mnt/data disk", type: "xfs" }]);
  });

  it("reads cgroup v2 limits and usage", () => {
    expect(parseMemoryMax("4294967296\n")).toBe(4294967296);
    expect(parseMemoryMax("max\n")).toBeNull();
    expect(parseMemoryMax(null)).toBeNull();
    expect(parseCpuMax("100000 100000\n")).toBe(1);
    expect(parseCpuMax("50000 100000")).toBe(0.5);
    expect(parseCpuMax("max 100000")).toBeNull();
    expect(parseCpuStatUsage("usage_usec 123456\nuser_usec 100\n")).toBe(123456);
    expect(parseCpuStatUsage(null)).toBeNull();
  });

  it("finds a process's start time even when its name has spaces and brackets", () => {
    const fields = Array.from({ length: 50 }, (_, i) => String(i + 3)); // field 3 … 52
    fields[0] = "S";
    fields[19] = "98765"; // field 22
    expect(procStartTicks(`1234 (node (next) server) ${fields.join(" ")}`)).toBe(98765);
  });
});
