import { describe, expect, it } from "vitest";
import { marketGroupOf } from "./markets";
import {
  addToPatch,
  buildAShareInstrument,
  buildFuturesInstrument,
  buildOkxInstrument,
  buildYahooInstrument,
  emptyWatchlistPatch,
  mergeWatchlist,
  removeFromPatch,
  resolveScanUniverse,
  sanitizeInstrument,
} from "./watchlist-edit";
import { WATCHLIST } from "./watchlist";

describe("watchlist merge", () => {
  it("removes a default, adds it back, and restores the original list", () => {
    const removed = removeFromPatch(emptyWatchlistPatch(), "fut.SS");
    expect(mergeWatchlist(removed).some((item) => item.id === "fut.SS")).toBe(false);
    expect(mergeWatchlist(removed)).toHaveLength(WATCHLIST.length - 1);

    const restoredOne = addToPatch(removed, WATCHLIST.find((item) => item.id === "fut.SS")!);
    expect(mergeWatchlist(restoredOne).map((item) => item.id)).toEqual(WATCHLIST.map((item) => item.id));

    const added = addToPatch(emptyWatchlistPatch(), {
      id: "fut.RB",
      name: "螺纹钢",
      venue: "SHFE",
      kind: "futures",
      root: "RB",
      priority: "core",
      snapshotContract: "RB0",
      contractQuality: "degraded",
      marketGroup: "futures",
    });
    expect(mergeWatchlist(added).some((item) => item.id === "fut.RB")).toBe(true);
    expect(mergeWatchlist(removeFromPatch(added, "fut.RB")).some((item) => item.id === "fut.RB")).toBe(false);
    expect(mergeWatchlist(emptyWatchlistPatch())).toHaveLength(WATCHLIST.length);
  });
});

describe("scan universe", () => {
  it("accepts a custom futures or OKX name and rejects A-shares and index proxies", () => {
    const rb = buildFuturesInstrument({ name: "螺纹钢", venue: "SHFE", root: "rb" });
    expect("error" in rb).toBe(false);
    const share = buildFuturesInstrument({ name: "茅台", venue: "SHFE", root: "600519" });
    expect(share).toEqual({ error: "这像 A 股代码。A 股请用单独的入口添加，别编成期货根码。" });
    const proxy = buildOkxInstrument("NQ-USDT-SWAP", "crypto", "纳指");
    expect("error" in proxy).toBe(true);

    const sol = buildOkxInstrument("SOL-USDT-SWAP", "crypto", "SOL");
    expect("error" in sol).toBe(false);
    if ("error" in sol) return;
    expect(sol.marketGroup).toBe("crypto");

    const forced = buildOkxInstrument("XAU-USDT-SWAP", "crypto");
    expect("error" in forced).toBe(false);
    if (!("error" in forced)) expect(marketGroupOf(forced)).toBe("metals");

    const ambiguous = buildOkxInstrument("SOL-USDT-SWAP", null);
    expect(ambiguous).toEqual({ error: "选一个分组：美股、加密货币或贵金属。" });

    const resolved = resolveScanUniverse([rb, { kind: "futures", root: "600519", venue: "SHFE", name: "茅台" }, sol], ["fut.RB", "okx.SOL"]);
    expect(resolved.instruments.map((item) => item.id)).toEqual(["fut.RB", "okx.SOL"]);
    expect(resolved.ids).toEqual(["fut.RB", "okx.SOL"]);
    expect(resolved.rejected).toBe(1);

    const defaults = resolveScanUniverse(undefined, ["fut.SS", "nope"]);
    expect(defaults.instruments).toHaveLength(WATCHLIST.length);
    expect(defaults.ids).toEqual(["fut.SS"]);
  });
});

describe("Yahoo symbols", () => {
  it("keeps a known pair, accepts another Yahoo symbol, and still rejects A-share codes", () => {
    expect(buildYahooInstrument({ symbol: "eurusd=x" })).toMatchObject({
      id: "yf.EURUSD",
      snapshotContract: "EURUSD=X",
      marketGroup: "fx",
      kind: "yahoo",
    });
    expect(buildYahooInstrument({ symbol: "NQ=F" })).toMatchObject({
      id: "yf.NQ",
      yahooFallbacks: ["^NDX"],
    });
    expect(buildYahooInstrument({ symbol: "600519" })).toEqual({
      error: "这像 A 股代码。A 股请用单独的入口添加，别编成期货根码。",
    });
    expect(buildYahooInstrument({ symbol: "sh600519" })).toEqual({
      error: "这像 A 股代码。A 股请用单独的入口添加，别编成期货根码。",
    });
    const gold = buildYahooInstrument({ name: "黄金", symbol: "GC=F" });
    expect(gold).toMatchObject({ id: "yf.GC", snapshotContract: "GC=F", venue: "YAHOO", marketGroup: "fx" });
    expect(buildFuturesInstrument({ venue: "SHFE", root: "NQ" })).toEqual({
      error: "纳指和日经不在可交易市场里，不用代理合约去代替。",
    });
    if ("error" in gold) return;
    expect(sanitizeInstrument(JSON.parse(JSON.stringify(gold)))).toMatchObject({ id: "yf.GC", snapshotContract: "GC=F" });
    const resolved = resolveScanUniverse([gold], ["yf.GC"]);
    expect(resolved.rejected).toBe(0);
    expect(resolved.ids).toEqual(["yf.GC"]);
  });
});

describe("A-share codes", () => {
  it("normalizes bare codes and identifies boards", () => {
    expect(buildAShareInstrument({ name: "茅台", code: "600519" })).toMatchObject({
      id: "ash.600519",
      root: "600519",
      snapshotContract: "sh600519",
      venue: "SSE",
      board: "主板",
      marketGroup: "a_share",
    });
    expect(buildAShareInstrument({ code: "300750" })).toMatchObject({ snapshotContract: "sz300750", board: "创业板" });
    expect(buildAShareInstrument({ code: "688981" })).toMatchObject({ snapshotContract: "sh688981", board: "科创板" });
    expect(buildAShareInstrument({ code: "830799" })).toMatchObject({ snapshotContract: "bj830799", board: "北交所" });
    expect(buildAShareInstrument({ code: "600519" })).toMatchObject({
      notes: expect.stringContaining("涨跌停 10%"),
    });
    const gem = buildAShareInstrument({ code: "300750" });
    if (!("error" in gem)) expect(gem.notes).toContain("涨跌停 20%");
  });

  it("rejects mismatched prefixes, unknown segments, and index proxies", () => {
    expect(buildAShareInstrument({ code: "sh000001" })).toEqual({ error: "这个号段属于 SZ，不要写 SH。" });
    expect(buildAShareInstrument({ code: "123456" })).toEqual({ error: "号段不认识。沪深用 6/0/3 开头，北交所用 8/4 开头。" });
    expect(buildAShareInstrument({ code: "60051" })).toEqual({ error: "A 股代码写 6 位数字，或带 sh / sz / bj 前缀。" });
    expect(buildAShareInstrument({ name: "纳指", code: "600519" })).toEqual({
      error: "纳指和日经不在可交易市场里，不用别的代码去代替。",
    });
  });

  it("survives a localStorage round trip via sanitizeInstrument", () => {
    const built = buildAShareInstrument({ name: "宁德时代", code: "300750" });
    if ("error" in built) throw new Error(built.error);
    expect(sanitizeInstrument(JSON.parse(JSON.stringify(built)))).toMatchObject({
      id: "ash.300750",
      snapshotContract: "sz300750",
      board: "创业板",
    });
    const resolved = resolveScanUniverse([built], ["ash.300750"]);
    expect(resolved.rejected).toBe(0);
    expect(resolved.ids).toEqual(["ash.300750"]);
    expect(marketGroupOf(resolved.instruments[0])).toBe("a_share");
  });
});
