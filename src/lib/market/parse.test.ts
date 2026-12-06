import { describe, expect, it } from "vitest";
import {
  monthCodes,
  parseAShareHq,
  parseAShareKLine,
  parseOkxCandles,
  parseSinaHq,
  parseSinaJsonp,
  pickMain,
  sinaToBars,
  type SinaK,
} from "./parse";

describe("Sina and OKX parsers", () => {
  it("reads the first-round hq field positions", () => {
    const text =
      'var hq_str_nf_SS2701="不锈钢2701,010000,13780.000,13845.000,13735.000,0.000,13795.000,13800.000,13795.000,0.000,13905.000,6,30,81499.000,56968,沪,不锈钢,2026-12-05,1";\nvar hq_str_nf_SR705="";';
    const quotes = parseSinaHq(text);
    expect(quotes[0]).toMatchObject({ code: "SS2701", last: 13795, volume: 81499, oi: 56968, tradeDate: "2026-12-05" });
    expect(quotes[1].empty).toBe(true);
    expect(pickMain(quotes)?.code).toBe("SS2701");
  });

  it("strips the Sina script prefix and keeps the signal candle", () => {
    const text = `/*<script>location.href='//sina.com';</script>*/
=([{"d":"2026-12-04 22:00:00","o":"13795.000","h":"13840.000","l":"13740.000","c":"13790.000","v":"1","p":"83922"}]);`;
    const bars = sinaToBars(parseSinaJsonp(text), "SS2701", "60m");
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({ open: 13795, high: 13840, low: 13740, close: 13790, confirm: true });
  });

  it("marks unfinished Sina minute bars unconfirmed", () => {
    const rows = [
      { d: "2026-12-05 14:00:00", o: "1", h: "2", l: "0.5", c: "1.5" },
      { d: "2026-12-06 11:30:00", o: "1", h: "2", l: "0.5", c: "1.5" },
    ];
    const now = new Date("2026-12-06T10:00:00+08:00");
    const bars = sinaToBars(rows as SinaK[], "SS2701", "60m", now);
    expect(bars.map((bar) => bar.confirm)).toEqual([true, false]);
  });

  it("holds today's Sina daily bar back from confirmation", () => {
    const rows = [
      { d: "2026-12-04", o: "1", h: "2", l: "0.5", c: "1.5" },
      { d: "2026-12-06", o: "1", h: "2", l: "0.5", c: "1.5" },
    ];
    const now = new Date("2026-12-06T15:30:00+08:00");
    const bars = sinaToBars(rows as SinaK[], "SS2701", "1d", now);
    expect(bars.map((bar) => bar.confirm)).toEqual([true, false]);
  });

  it("keeps OKX confirm flags and Shanghai time", () => {
    const body = JSON.stringify({
      code: "0",
      data: [
        ["1796486400000", "3791.8", "3793.1", "3788.7", "3791.3", "1", "1", "1", "0"],
        ["1796461200000", "1", "2", "0.5", "1.5", "1", "1", "1", "1"],
      ],
    });
    const bars = parseOkxCandles(body, "XAU-USDT-SWAP", "1H");
    expect(bars.map((bar) => bar.confirm)).toEqual([true, false]);
    expect(bars[0].time < bars[1].time).toBe(true);
    expect(bars[1].time.endsWith("00:00:00")).toBe(true);
  });

  it("builds YYMM and CZCE YMM candidates", () => {
    expect(monthCodes(2026, 12, 1, "yymm")).toEqual(["2612", "2701"]);
    expect(monthCodes(2026, 12, 1, "ymm")).toEqual(["612", "701"]);
  });
});

describe("A-share parsers", () => {
  const quoteText = (last: string) => {
    const fields = Array.from({ length: 32 }, () => "0");
    fields[0] = "测试股票";
    fields[3] = last;
    fields[30] = "2026-12-04";
    fields[31] = "15:00:00";
    return `var hq_str_sh600519="${fields.join(",")}";\nvar hq_str_bj830799="${fields.map((f, i) => (i === 3 ? "0" : f)).join(",")}";`;
  };

  it("reads A-share quotes and treats all-zero BJ quotes as empty", () => {
    const quotes = parseAShareHq(quoteText("1513.00"));
    expect(quotes[0]).toMatchObject({ code: "sh600519", last: 1513, tradeDate: "2026-12-04", clock: "15:00:00", empty: false });
    expect(quotes[1]).toMatchObject({ code: "bj830799", empty: true, last: 0 });
  });

  it("maps A-share K-line fields and strips a midnight stamp from daily bars", () => {
    const body = JSON.stringify([
      { day: "2026-12-04 15:00:00", open: "1", high: "2", low: "0.5", close: "1.5", volume: "100" },
      { day: "2026-12-03 00:00:00", open: "1", high: "2", low: "0.5", close: "1.4", volume: "200" },
      { day: "2026-12-04 00:00:00", open: "1", high: "2", low: "0.5", close: "1.6", volume: "300" },
    ]);
    const rows = parseAShareKLine(body);
    expect(rows.map((row) => row.d)).toEqual(["2026-12-04 15:00:00", "2026-12-03", "2026-12-04"]);
    const now = new Date("2026-12-04T16:00:00+08:00");
    expect(sinaToBars([rows[0]], "sh600519", "60m", now)[0].confirm).toBe(true);
    const daily = sinaToBars(rows.slice(1), "sh600519", "1d", now);
    expect(daily.map((bar) => bar.confirm)).toEqual([true, false]);
    expect(parseAShareKLine("not json")).toEqual([]);
  });
});
