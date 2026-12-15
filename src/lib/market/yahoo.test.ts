import { describe, expect, it } from "vitest";
import { formatShanghai } from "../time";
import { parseYahooChart } from "./yahoo";

const at = (sec: number) => new Date(sec * 1000);

describe("Yahoo chart parsing", () => {
  it("floors the live bar, drops null OHLC, and keeps only closed bars confirmed", () => {
    const now = at(1_700_001_640);
    const body = JSON.stringify({
      chart: {
        result: [
          {
            meta: {
              symbol: "EURUSD=X",
              regularMarketPrice: 1.0805,
              regularMarketTime: 1_700_001_640,
            },
            timestamp: [1_700_001_000, 1_700_001_300, 1_700_001_450, 1_700_001_640],
            indicators: {
              quote: [
                {
                  open: [1.07, null, 1.2, 1.08],
                  high: [1.08, 1.09, 1.1, 1.081],
                  low: [1.06, 1.05, 1.3, 1.079],
                  close: [1.075, 1.07, 1.15, 1.0805],
                  volume: [0, 0, 1, null],
                },
              ],
            },
          },
        ],
        error: null,
      },
    });
    const parsed = parseYahooChart(body, "EURUSD=X", "5m", now);
    expect(parsed.meta).toEqual({ symbol: "EURUSD=X", price: 1.0805, timeMs: 1_700_001_640_000 });
    expect(parsed.bars).toHaveLength(2);
    expect(parsed.bars[0]).toMatchObject({
      time: formatShanghai(at(1_700_001_000)),
      close: 1.075,
      confirm: true,
      source: "yahoo",
      contract: "EURUSD=X",
      timeframe: "5m",
    });
    expect(parsed.bars[1]).toMatchObject({
      time: formatShanghai(at(1_700_001_600)),
      close: 1.0805,
      confirm: false,
      volume: 0,
    });
  });

  it("rejects an error payload and an empty result without inventing bars", () => {
    expect(() =>
      parseYahooChart(
        JSON.stringify({ chart: { result: null, error: { code: "Not Found", description: "No data found, symbol may be delisted" } } }),
        "NOPE",
        "15m",
      ),
    ).toThrow(/No data found/);
    expect(parseYahooChart(JSON.stringify({ chart: { result: null, error: null } }), "EURUSD=X", "60m").bars).toEqual([]);
    expect(() => parseYahooChart("not-json", "EURUSD=X", "5m")).toThrow(/JSON/);
  });

  it("uses the 60-minute grid for hourly bars", () => {
    const open = 1_700_002_800;
    const now = at(open + 100);
    const body = JSON.stringify({
      chart: {
        result: [
          {
            meta: { symbol: "CL=F", regularMarketPrice: 76.03, regularMarketTime: open + 100 },
            timestamp: [open + 100],
            indicators: { quote: [{ open: [76], high: [76.4], low: [75.8], close: [76.03], volume: [12] }] },
          },
        ],
        error: null,
      },
    });
    const parsed = parseYahooChart(body, "CL=F", "60m", now);
    expect(parsed.bars).toHaveLength(1);
    expect(parsed.bars[0]?.time).toBe(formatShanghai(at(open)));
    expect(parsed.bars[0]?.confirm).toBe(false);
  });
});
