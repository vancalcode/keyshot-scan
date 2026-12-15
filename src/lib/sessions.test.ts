import { describe, expect, it } from "vitest";
import { instrumentsInGroup, marketGroupOf, MARKET_GROUPS } from "./markets";
import { freshestBar, labelFromBar, quoteLabel } from "./quote";
import type { Bar } from "./types";
import {
  FEED_STALE_MS,
  aShareGroupPlan,
  aShareInSession,
  feedIsStale,
  formatCountdown,
  formatSessionWhen,
  futuresGroupPlan,
  futuresInSession,
  fxGroupPlan,
  fxInSession,
  instrumentRefreshable,
  nextAShareOpen,
  nextFxOpen,
  nextFuturesOpen,
  usCashOpen,
} from "./sessions";
import { buildAShareInstrument } from "./watchlist-edit";
import { WATCHLIST } from "./watchlist";

const at = (iso: string) => new Date(iso);

describe("market groups", () => {
  it("splits the watchlist into futures, A shares, US swaps, crypto, and metals", () => {
    expect(MARKET_GROUPS.map((group) => group.label)).toEqual(["国内期货", "A 股", "美股", "加密货币", "贵金属", "外汇/指数/原油"]);
    expect(instrumentsInGroup("fx").map((item) => item.root)).toEqual([
      "EURUSD",
      "GBPUSD",
      "USDJPY",
      "AUDUSD",
      "NZDUSD",
      "USDCHF",
      "NQ",
      "NIY",
      "CL",
    ]);
    expect(instrumentsInGroup("futures")).toHaveLength(17);
    expect(instrumentsInGroup("us").map((item) => item.root)).toEqual(["NVDA", "MSFT", "AAPL", "META", "ORCL"]);
    expect(instrumentsInGroup("crypto").map((item) => item.root)).toEqual(["BTC", "ETH"]);
    expect(instrumentsInGroup("metals").map((item) => item.root)).toEqual(["XAU", "XAG"]);
    expect(WATCHLIST.every((item) => marketGroupOf(item))).toBe(true);
    expect(marketGroupOf(WATCHLIST.find((item) => item.root === "XAU")!)).toBe("metals");
  });
});

describe("domestic futures sessions", () => {
  const sundayNightGap = at("2026-12-06T02:50:00+08:00");
  const sundayOpen = at("2026-12-06T21:10:00+08:00");
  const saturdayMorning = at("2026-12-05T00:30:00+08:00");
  const saturdayDay = at("2026-12-05T10:00:00+08:00");
  const mondayLunch = at("2026-12-07T12:00:00+08:00");
  const mondayAfterClose = at("2026-12-07T16:00:00+08:00");
  const fridayLate = at("2026-12-11T23:30:00+08:00");

  it("keeps the whole futures group closed on Sunday before the night session", () => {
    for (const item of instrumentsInGroup("futures")) {
      expect(futuresInSession(item.root, sundayNightGap)).toBe(false);
    }
    const plan = futuresGroupPlan(sundayNightGap);
    expect(plan.open).toBe(false);
    expect(plan.ids).toEqual([]);
    expect(plan.nextLabel).toBe("今天 21:00");
    expect(nextFuturesOpen("SS", sundayNightGap)?.toISOString()).toBe(at("2026-12-06T21:00:00+08:00").toISOString());
    expect(nextFuturesOpen("LH", sundayNightGap)?.toISOString()).toBe(at("2026-12-07T09:00:00+08:00").toISOString());
  });

  it("opens night products on Sunday 21:00 and leaves no-night products closed", () => {
    expect(futuresInSession("SS", sundayOpen)).toBe(true);
    expect(futuresInSession("JD", sundayOpen)).toBe(true);
    expect(futuresInSession("LC", sundayOpen)).toBe(true);
    expect(futuresInSession("LH", sundayOpen)).toBe(false);
    expect(futuresInSession("EC", sundayOpen)).toBe(false);
    expect(futuresGroupPlan(sundayOpen).open).toBe(true);
    expect(futuresGroupPlan(sundayOpen).ids).not.toContain("fut.LH");
    expect(futuresGroupPlan(sundayOpen).ids).toContain("fut.SS");
    expect(futuresGroupPlan(sundayOpen).ids).toContain("fut.LC");
  });

  it("points lithium carbonate at the same-evening night session after the day close", () => {
    const mondayAfterClose = at("2026-12-07T17:31:00+08:00");
    expect(futuresInSession("LC", mondayAfterClose)).toBe(false);
    expect(nextFuturesOpen("LC", mondayAfterClose)?.toISOString()).toBe(at("2026-12-07T21:00:00+08:00").toISOString());
    expect(formatSessionWhen(nextFuturesOpen("LC", mondayAfterClose)!, mondayAfterClose)).toBe("今天 21:00");
  });

  it("still treats Friday-night metals as open just after midnight Saturday", () => {
    expect(futuresInSession("SS", saturdayMorning)).toBe(true);
    expect(futuresInSession("CU", saturdayMorning)).toBe(true);
    expect(futuresInSession("JD", saturdayMorning)).toBe(false);
    expect(futuresInSession("LH", saturdayMorning)).toBe(false);
    expect(futuresGroupPlan(saturdayDay).open).toBe(false);
    expect(futuresGroupPlan(saturdayDay).nextLabel).toBe("周日 21:00");
  });

  it("treats the weekday lunch break as in session and the evening gap as closed", () => {
    expect(futuresInSession("JD", mondayLunch)).toBe(true);
    expect(futuresInSession("LH", mondayLunch)).toBe(true);
    expect(futuresInSession("JD", mondayAfterClose)).toBe(false);
    expect(nextFuturesOpen("JD", mondayAfterClose)?.toISOString()).toBe(at("2026-12-07T21:00:00+08:00").toISOString());
    expect(nextFuturesOpen("LH", mondayAfterClose)?.toISOString()).toBe(at("2026-12-08T09:00:00+08:00").toISOString());
  });

  it("keeps the 01:00 metals open after the 23:00 products have stopped", () => {
    expect(futuresInSession("SS", fridayLate)).toBe(true);
    expect(futuresInSession("JD", fridayLate)).toBe(false);
    expect(nextFuturesOpen("JD", fridayLate)?.toISOString()).toBe(at("2026-12-13T21:00:00+08:00").toISOString());
  });
});

describe("OKX session notes and quote clocks", () => {
  it("treats crypto as always due and US cash as closed on Sunday morning in Shanghai", () => {
    const now = at("2026-12-06T02:51:00+08:00");
    expect(usCashOpen(now)).toBe(false);
    expect(usCashOpen(at("2026-12-07T23:00:00+08:00"))).toBe(true);
    expect(feedIsStale(now.getTime() - FEED_STALE_MS - 1, now.getTime())).toBe(true);
    expect(feedIsStale(now.getTime() - 60_000, now.getTime())).toBe(false);
  });

  it("prints a same-day Shanghai clock without the bar date", () => {
    const now = at("2026-12-06T02:51:00+08:00");
    expect(quoteLabel(43655.5, at("2026-12-06T02:51:00+08:00"), now)).toBe("43655.5 · 02:51");
    expect(quoteLabel(13795, at("2026-12-05T01:00:00+08:00"), now)).toBe("13795 · 12-05 01:00");
  });

  it("formats the refresh countdown", () => {
    expect(formatCountdown(2 * 60_000 + 48_000)).toBe("2:48 后刷新");
  });

  it("uses the newer 15-minute bar instead of the older 1-hour open", () => {
    const hour: Bar = {
      contract: "BTC-USDT-SWAP",
      timeframe: "1H",
      time: "2026-12-06 02:00:00",
      open: 1,
      high: 1,
      low: 1,
      close: 43596,
      volume: 1,
      confirm: false,
      source: "okx",
    };
    const quarter: Bar = { ...hour, timeframe: "15m", time: "2026-12-06 02:45:00", close: 43652 };
    const bar = freshestBar({ "1H": [hour], "15m": [quarter] });
    expect(bar?.close).toBe(43652);
    expect(labelFromBar(bar!, at("2026-12-06T02:51:00+08:00"))).toBe("43652 · 02:45");
  });
});

describe("FX, index and oil sessions", () => {
  const saturdayMorning = at("2026-12-05T05:30:00+08:00");
  const saturdayAfterClose = at("2026-12-05T06:10:00+08:00");
  const sunday = at("2026-12-06T22:00:00+08:00");
  const mondayBefore = at("2026-12-07T05:30:00+08:00");
  const mondayOpen = at("2026-12-07T06:00:00+08:00");
  const tuesdayMaintenance = at("2026-12-08T06:30:00+08:00");
  const julyMondayEarly = at("2026-07-06T04:50:00+08:00");
  const julyMondayOpen = at("2026-07-06T05:10:00+08:00");
  const julySaturdayStill = at("2026-07-11T04:50:00+08:00");
  const julySaturdayClosed = at("2026-07-11T05:10:00+08:00");

  it("follows New York 17:00, which is 06:00 Shanghai in winter and 05:00 in summer", () => {
    expect(fxInSession(saturdayMorning)).toBe(true);
    expect(fxInSession(saturdayAfterClose)).toBe(false);
    expect(fxInSession(sunday)).toBe(false);
    expect(fxInSession(mondayBefore)).toBe(false);
    expect(fxInSession(mondayOpen)).toBe(true);
    expect(fxInSession(tuesdayMaintenance)).toBe(true);
    expect(fxInSession(julyMondayEarly)).toBe(false);
    expect(fxInSession(julyMondayOpen)).toBe(true);
    expect(fxInSession(julySaturdayStill)).toBe(true);
    expect(fxInSession(julySaturdayClosed)).toBe(false);
  });

  it("stops the group on the weekend and names the next Shanghai open", () => {
    expect(fxGroupPlan(saturdayAfterClose).open).toBe(false);
    expect(fxGroupPlan(saturdayAfterClose).ids).toEqual([]);
    expect(fxGroupPlan(saturdayAfterClose).nextLabel).toBe("周一 06:00");
    const winterOpen = nextFxOpen(saturdayAfterClose);
    expect(winterOpen).not.toBeNull();
    expect(formatSessionWhen(winterOpen!, saturdayAfterClose)).toBe("周一 06:00");
    expect(fxGroupPlan(mondayOpen).open).toBe(true);
    expect(fxGroupPlan(mondayOpen).ids).toContain("yf.EURUSD");
    expect(fxGroupPlan(mondayOpen).ids).toContain("yf.CL");
    expect(fxGroupPlan(julySaturdayClosed).nextLabel).toBe("周一 05:00");
    expect(instrumentRefreshable(instrumentsInGroup("fx")[0]!, saturdayAfterClose, null)).toBe(false);
    expect(instrumentRefreshable(instrumentsInGroup("fx")[0]!, mondayOpen, null)).toBe(true);
  });
});

describe("A-share sessions", () => {
  const share = buildAShareInstrument({ name: "宁德时代", code: "300750" });
  if ("error" in share) throw new Error(share.error);
  const list = [share];

  it("opens 09:30–11:30 and 13:00–15:00 on weekdays only", () => {
    expect(aShareInSession(at("2026-12-07T09:29:00+08:00"))).toBe(false);
    expect(aShareInSession(at("2026-12-07T10:00:00+08:00"))).toBe(true);
    expect(aShareInSession(at("2026-12-07T12:00:00+08:00"))).toBe(false);
    expect(aShareInSession(at("2026-12-07T14:00:00+08:00"))).toBe(true);
    expect(aShareInSession(at("2026-12-07T15:01:00+08:00"))).toBe(false);
    expect(aShareInSession(at("2026-12-05T10:00:00+08:00"))).toBe(false);
  });

  it("gates the group and refresh by the same session", () => {
    const morning = at("2026-12-07T10:00:00+08:00");
    const lunch = at("2026-12-07T12:00:00+08:00");
    expect(aShareGroupPlan(morning, list)).toEqual({ open: true, nextLabel: null, ids: ["ash.300750"] });
    expect(aShareGroupPlan(lunch, list).ids).toEqual([]);
    expect(aShareGroupPlan(lunch, list).nextLabel).toBe("今天 13:00");
    expect(nextAShareOpen(lunch)?.toISOString()).toBe(at("2026-12-07T13:00:00+08:00").toISOString());
    expect(instrumentRefreshable(share, morning, null)).toBe(true);
    expect(instrumentRefreshable(share, lunch, null)).toBe(false);
  });
});
