import { describe, expect, it } from "vitest";
import { chartLinesFor, chartMarkersFor, isSourceTimeframe, isTradeTimeframe, normalizeChartTf } from "./chart-filter";
import type { ChartLevels } from "./types";

const levels: ChartLevels = {
  sourceTf: "60m",
  lines: [
    { price: 100, title: "等低 100", kind: "eq" },
    { price: 101, title: "入场 101", kind: "entry" },
    { price: 99, title: "止损 99", kind: "stop" },
    { price: 105, title: "目标 105", kind: "target" },
  ],
  markers: [
    { time: "2026-12-01 10:00:00", position: "belowBar", text: "等低", kind: "eq" },
    { time: "2026-12-04 22:00:00", position: "belowBar", text: "信号", kind: "signal" },
  ],
};

describe("chart filtering by source timeframe", () => {
  it("normalises OKX 1H onto the 60m tab and drops 4H", () => {
    expect(normalizeChartTf("1H")).toBe("60m");
    expect(normalizeChartTf("60m")).toBe("60m");
    expect(normalizeChartTf("4H")).toBeNull();
    expect(normalizeChartTf(undefined)).toBeNull();
  });

  it("draws entry/stop/target only on the signal timeframe", () => {
    expect(chartLinesFor(levels, "60m")).toHaveLength(4);
    expect(chartMarkersFor(levels, "60m")).toHaveLength(2);
    expect(chartLinesFor(levels, "1d").map((line) => line.kind)).toEqual(["eq"]);
    expect(chartMarkersFor(levels, "15m").map((marker) => marker.kind)).toEqual(["eq"]);
  });

  it("treats OKX source 1H as the 60m tab", () => {
    const okx = { ...levels, sourceTf: "1H" as const };
    expect(isSourceTimeframe(okx, "60m")).toBe(true);
    expect(chartLinesFor(okx, "60m")).toHaveLength(4);
    expect(chartLinesFor(okx, "1d").map((line) => line.kind)).toEqual(["eq"]);
  });

  it("keeps everything when the payload has no source timeframe", () => {
    const unknown = { ...levels, sourceTf: undefined };
    expect(chartLinesFor(unknown, "1d")).toHaveLength(4);
    expect(chartMarkersFor(unknown, "5m")).toHaveLength(2);
  });

  it("keeps observation levels on other timeframes", () => {
    const observation: ChartLevels = {
      sourceTf: "15m",
      lines: [{ price: 50, title: "观察 50", kind: "observation" }],
      markers: [],
    };
    expect(chartLinesFor(observation, "1d").map((line) => line.kind)).toEqual(["observation"]);
  });

  it("treats a 4H source as non-source on every tab", () => {
    const fourHour = { ...levels, sourceTf: "4H" as const };
    expect(isSourceTimeframe(fourHour, "60m")).toBe(false);
    expect(chartLinesFor(fourHour, "1d").map((line) => line.kind)).toEqual(["eq"]);
  });
});

describe("entry timeframe", () => {
  it("draws the trade plan on the fill timeframe as well", () => {
    const withEntry = {
      ...levels,
      entryTf: "15m" as const,
      markers: [...levels.markers, { time: "2026-12-07 09:15:00", position: "belowBar" as const, text: "入场 C", kind: "entry" as const }],
    };
    expect(isTradeTimeframe(withEntry, "15m")).toBe(true);
    expect(isTradeTimeframe(withEntry, "60m")).toBe(true);
    expect(isTradeTimeframe(withEntry, "1d")).toBe(false);
    expect(chartLinesFor(withEntry, "15m")).toHaveLength(4);
    expect(chartMarkersFor(withEntry, "15m").map((marker) => marker.kind)).toContain("entry");
    expect(chartMarkersFor(withEntry, "1d").map((marker) => marker.kind)).toEqual(["eq"]);
  });
});
