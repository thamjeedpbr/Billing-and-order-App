import { describe, expect, it, vi } from "vitest";
import { DbStallError, limitSql, queryTimeoutMs, DEFAULT_QUERY_TIMEOUT_MS } from "@/lib/db/query-limit";

// a stand-in for a postgres.js client: unsafe() gives a lazy query that answers after `ms` (or never)
function fakeSql(answerAfter: number | null) {
  const query = (rows: unknown) => {
    const p = new Promise((res) => { if (answerAfter !== null) setTimeout(() => res(rows), answerAfter); });
    return Object.assign(p, { values: () => query([["v"]]), cancel: () => {} });
  };
  const sql = {
    unsafe: vi.fn((...q: string[]) => query(q.length ? [{ ok: 1 }] : [])),
    begin: vi.fn(async (fn: (tx: unknown) => unknown) => fn(sql)),
    savepoint: vi.fn(async (fn: (tx: unknown) => unknown) => fn(sql)),
    options: { parsers: {} },
  };
  return sql;
}

describe("query time limit (lib/db/query-limit.ts)", () => {
  it("passes answers through", async () => {
    const onStall = vi.fn();
    const sql = limitSql(fakeSql(5), { ms: 200, onStall });
    expect(await sql.unsafe("select 1")).toEqual([{ ok: 1 }]);
    expect(await sql.unsafe("select 1").values()).toEqual([["v"]]);
    expect(onStall).not.toHaveBeenCalled();
  });

  it("a query that never answers fails and reports the stall", async () => {
    const onStall = vi.fn();
    const sql = limitSql(fakeSql(null), { ms: 30, onStall });
    await expect(sql.unsafe("select 1")).rejects.toBeInstanceOf(DbStallError);
    await expect(sql.unsafe("select 1").values()).rejects.toBeInstanceOf(DbStallError);
    expect(onStall).toHaveBeenCalled();
  });

  it("limits each statement inside a transaction and a savepoint", async () => {
    const onStall = vi.fn();
    const sql = limitSql(fakeSql(null), { ms: 30, onStall });
    await expect(sql.begin(async (tx) => (tx as typeof sql).unsafe("select 1"))).rejects.toBeInstanceOf(DbStallError);
    await expect(sql.begin(async (tx) => (tx as typeof sql).savepoint(async (sp) => (sp as typeof sql).unsafe("x")))).rejects.toBeInstanceOf(DbStallError);
    expect(onStall).toHaveBeenCalledTimes(2);
  });

  it("0 turns the limit off; the default is a minute", () => {
    const raw = fakeSql(null);
    expect(limitSql(raw, { ms: 0, onStall: () => {} })).toBe(raw);
    expect(queryTimeoutMs({})).toBe(DEFAULT_QUERY_TIMEOUT_MS);
    expect(queryTimeoutMs({ DB_QUERY_TIMEOUT_MS: "0" })).toBe(0);
    expect(queryTimeoutMs({ DB_QUERY_TIMEOUT_MS: "15000" })).toBe(15000);
    expect(queryTimeoutMs({ DB_QUERY_TIMEOUT_MS: "abc" })).toBe(DEFAULT_QUERY_TIMEOUT_MS);
  });
});
