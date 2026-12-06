import type { ChartLevels, Timeframe } from "./types";

type ChartTimeframe = Extract<Timeframe, "1d" | "60m" | "15m" | "5m">;

/**
 * Hand-documented levels from the 2026-12-05 snapshot. These are data, not
 * engine rules: they only apply when the exact signal candle is still present
 * in the fetched series, so a new scan can never resurrect a stale chart.
 */
export interface DocumentedLevels {
  id: string;
  /** Timeframe whose candles carry the documented signal. */
  tf: ChartTimeframe;
  /** Sharpest timestamp prefix of the signal candle, e.g. "2026-12-04 22:00". */
  signalPrefix: string;
  low: number;
  close: number;
  levels: ChartLevels;
}

export const DOCUMENTED_LEVELS: DocumentedLevels[] = [
  {
    id: "fut.SS",
    tf: "60m",
    signalPrefix: "2026-12-04 22:00",
    low: 13740,
    close: 13790,
    levels: {
      sourceTf: "60m",
      lines: [
        { price: 13767.5, title: "等低 13767.5", kind: "eq" },
        { price: 13790, title: "入场 13790", kind: "entry" },
        { price: 13737, title: "止损 13737", kind: "stop" },
        { price: 13995, title: "目标 13995", kind: "target" },
      ],
      markers: [
        { time: "2026-11-30 10:00:00", position: "belowBar", text: "等低", kind: "eq" },
        { time: "2026-12-01 10:00:00", position: "belowBar", text: "等低", kind: "eq" },
        { time: "2026-12-04 22:00:00", position: "belowBar", text: "信号", kind: "signal" },
      ],
    },
  },
];

/** True only while the documented signal candle is intact and never closed back below its sweep extreme. */
export function documentedStillValid(entry: DocumentedLevels, candles: { time: string; low: number; close: number }[]): boolean {
  const index = candles.findIndex((candle) => candle.time.startsWith(entry.signalPrefix));
  if (index < 0) return false;
  const signal = candles[index];
  if (signal.low !== entry.low || signal.close !== entry.close) return false;
  return candles.slice(index + 1).every((candle) => candle.close >= entry.low);
}
