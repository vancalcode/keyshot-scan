import type { Bar, Side, Timeframe } from "../types";

/**
 * Entry refinement after the next-bar confirmation (黄总 2026-12-07).
 *
 * The entry already exists: it is the close of the bar after the signal
 * candle. This module only looks for a BETTER fill inside that window
 * (signal bar close → confirming bar close) on the next smaller timeframe:
 *   C: the small frame sweeps its own prior low/high and closes back, holding
 *      the stop. Deepest counter-move, best fill.
 *   B: price comes back into the big signal candle's range and closes on the
 *      safe side of the stop. A normal pullback.
 *   A: the first small bar closes through the signal candle's high/low.
 *      Chasing, worst of the three.
 *
 * The stop never moves: it is the big signal candle's wick extreme, so a
 * refinement is only accepted when it does not pay up over the confirmation
 * close. Nothing here gates the entry board any more.
 */
export type EntryKind = "A" | "B" | "C";

export interface EntryPoint {
  kind: EntryKind;
  score: number;
  price: number;
  time: string;
  tf: Timeframe;
  note: string;
}

export const ENTRY_SCORE: Record<EntryKind, number> = { C: 12, B: 8, A: 4 };
export const ENTRY_NOTE: Record<EntryKind, string> = {
  C: "小周期再清扫 · 逆小趋势",
  B: "回踩信号K区间守住",
  A: "直接突破 · 追",
};

/**
 * Next smaller timeframe used to look for the fill. `1H` and `60m` are the
 * same period under two labels (OKX vs Sina futures), and both step down to
 * 15m; `1d` steps to the hourly frame. Without this, every OKX 1H / daily
 * signal fell through to "no smaller frame" and could never show an entry.
 */
const SMALLER: Partial<Record<Timeframe, Timeframe>> = {
  "1d": "60m",
  "4H": "15m",
  "1H": "15m",
  "60m": "15m",
  "15m": "5m",
};

export function smallerTimeframe(tf: Timeframe): Timeframe | null {
  return SMALLER[tf] ?? null;
}

/** `1H` and `60m` are interchangeable; feeds only carry one of them. */
export function frameAlias(tf: Timeframe): Timeframe | null {
  if (tf === "60m") return "1H";
  if (tf === "1H") return "60m";
  return null;
}

function safeClose(bar: Bar, side: Side, stop: number): boolean {
  return side === "long" ? bar.close > stop : bar.close < stop;
}

/**
 * `bars` is the smaller timeframe's prepared bars. Only closed bars inside
 * (signalTime, confirmTime] count: the fill has to be available before the
 * confirming bar closes, otherwise it is hindsight.
 */
export function findEntry(
  bars: Bar[],
  tf: Timeframe,
  side: Side,
  signalOhlc: [number, number, number, number],
  signalTime: string,
  confirmTime: string,
  stop: number,
): EntryPoint | null {
  const signalHigh = signalOhlc[1];
  const signalLow = signalOhlc[2];
  const window = bars.filter(
    (bar) => bar.confirm && !bar.anomaly && bar.time > signalTime && bar.time <= confirmTime,
  );
  if (window.length === 0) return null;

  const candidates: EntryPoint[] = [];

  // C: the small frame's own prior extreme is swept and reclaimed, without
  // paying up over the signal candle. `prior` starts at the first bar of the
  // window, so this is a small-timeframe washout, not the big signal low.
  let prior: number | undefined;
  for (const bar of window) {
    if (prior != null) {
      const swept = side === "long" ? bar.low < prior : bar.high > prior;
      const reclaimed = side === "long" ? bar.close > prior : bar.close < prior;
      const inside = side === "long" ? bar.close <= signalHigh : bar.close >= signalLow;
      if (swept && reclaimed && inside && safeClose(bar, side, stop)) {
        candidates.push({
          kind: "C",
          score: ENTRY_SCORE.C,
          price: bar.close,
          time: bar.time,
          tf,
          note: ENTRY_NOTE.C,
        });
        break;
      }
    }
    prior =
      prior == null
        ? side === "long"
          ? bar.low
          : bar.high
        : side === "long"
          ? Math.min(prior, bar.low)
          : Math.max(prior, bar.high);
  }

  // B: first close back inside the big signal candle's range, on the safe
  // side of the stop.
  const bBar = window.find(
    (bar) =>
      bar.close >= signalLow &&
      bar.close <= signalHigh &&
      safeClose(bar, side, stop),
  );
  if (bBar) {
    candidates.push({
      kind: "B",
      score: ENTRY_SCORE.B,
      price: bBar.close,
      time: bBar.time,
      tf,
      note: ENTRY_NOTE.B,
    });
  }

  // A: first small bar that closes through the big signal candle's high/low.
  const aBar = window.find((bar) =>
    side === "long" ? bar.close > signalHigh : bar.close < signalLow,
  );
  if (aBar) {
    candidates.push({
      kind: "A",
      score: ENTRY_SCORE.A,
      price: aBar.close,
      time: aBar.time,
      tf,
      note: ENTRY_NOTE.A,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || (a.time < b.time ? -1 : 1));
  return candidates[0];
}
