import type { Bar, Side, Timeframe } from "../types";

/**
 * Entry timing after a hard signal is confirmed by follow-through.
 *
 * Big timeframe gives the direction (顺大趋势); the smaller timeframe is only
 * used to wait for a counter-move / washout before entering (逆小趋势).
 * A/B/C are graded C > B > A:
 *   C: the smaller timeframe re-runs the whole "前低/前高 swept and reclaimed"
 *      structure. Deepest counter-move, best entry.
 *   B: price comes back into the big signal candle's range and holds the
 *      nearby prior low/high. A normal pullback.
 *   A: the first small bar simply closes through the big signal candle's
 *      high/low. Chasing momentum, worst of the three.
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

/** Next smaller timeframe used to look for the entry. */
export function smallerTimeframe(tf: Timeframe): Timeframe | null {
  // 1d -> 60m directly: 4H/1H are the OKX cross-timeframe context frames,
  // not entry frames for the domestic futures ladder.
  const ladder: Timeframe[] = ["1d", "60m", "15m", "5m"];
  const at = ladder.indexOf(tf);
  return at >= 0 && at + 1 < ladder.length ? ladder[at + 1] : null;
}

function isSweepAndReclaim(bars: Bar[], side: Side, priorExtreme: number): Bar | null {
  for (const bar of bars) {
    if (!bar.confirm || bar.anomaly) continue;
    const swept = side === "long" ? bar.low < priorExtreme : bar.high > priorExtreme;
    const reclaimed = side === "long" ? bar.close > priorExtreme : bar.close < priorExtreme;
    if (swept && reclaimed) return bar;
  }
  return null;
}

/**
 * `bars` is the smaller timeframe's prepared bars; only bars after the big
 * signal time are considered. `signalOhlc` / `signalTime` come from the big
 * timeframe. Returns the best-scoring entry found, or null.
 */
export function findEntry(
  bars: Bar[],
  tf: Timeframe,
  side: Side,
  signalOhlc: [number, number, number, number],
  signalTime: string,
): EntryPoint | null {
  const signalHigh = signalOhlc[1];
  const signalLow = signalOhlc[2];
  const after = bars.filter((bar) => bar.confirm && !bar.anomaly && bar.time > signalTime);
  if (after.length === 0) return null;

  const candidates: EntryPoint[] = [];

  // C: on the smaller timeframe, the nearby prior low/high is swept and the
  // bar closes back above it. Use the most recent swing extreme before the
  // reclaim as the pool, approximated by the lowest low / highest high of the
  // bars preceding the reclaim within this window.
  const cBar = isSweepAndReclaim(after, side, side === "long" ? signalLow : signalHigh);
  if (cBar) {
    candidates.push({
      kind: "C",
      score: ENTRY_SCORE.C,
      price: cBar.close,
      time: cBar.time,
      tf,
      note: ENTRY_NOTE.C,
    });
  }

  // B: price trades back into the big signal candle's range but holds the
  // signal candle's near side (其前低/前高). Entry at that holding close.
  const bBar = after.find((bar) => {
    const inRange = side === "long" ? bar.low <= signalHigh && bar.high >= signalLow : bar.high >= signalLow && bar.low <= signalHigh;
    const held = side === "long" ? bar.close >= signalLow : bar.close <= signalHigh;
    // A breakout close belongs to A, not B: B is a pullback that stays inside
    // the big signal candle's range.
    const brokeOut = side === "long" ? bar.close > signalHigh : bar.close < signalLow;
    return inRange && held && !brokeOut;
  });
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
  const aBar = after.find((bar) =>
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
