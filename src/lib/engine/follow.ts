import type { Bar, Side } from "../types";

/**
 * Follow-through after a signal candle. Doc 8.8 forbids using an unfinished
 * bar to promote a signal, so every judgement here uses closed bars only.
 *
 * A: a later closed bar breaks the signal candle's high (long) / low (short).
 *    Strong follow -> the setup graduates from HARD_SIGNAL to the entry board.
 * C: the next closed bar retests the signal candle's range but holds above the
 *    sweep extreme (long) / below it (short). Weak follow, low score.
 * flat: several closed bars later, none broke the signal high/low and every
 *    bar held the sweep extreme. "Too slow", lowest score.
 * none: no closed bar after the signal yet.
 */
export type FollowKind = "A" | "C" | "flat" | "none";

export interface FollowState {
  kind: FollowKind;
  /** 0-12, A > C > flat > none. */
  score: number;
  note: string;
  breakTime?: string;
  breakPrice?: number;
}

export const FOLLOW_NOTE_A = "跟随确认";
export const FOLLOW_NOTE_C = "弱跟随 · 等继续";
export const FOLLOW_NOTE_FLAT = "震荡不破 · 太墨迹";
export const FOLLOW_NOTE_NONE = "等跟随 · 暂无入场";

const FOLLOW_SCORE: Record<FollowKind, number> = { A: 12, C: 5, flat: 2, none: 0 };
const FOLLOW_NOTE: Record<FollowKind, string> = {
  A: FOLLOW_NOTE_A,
  C: FOLLOW_NOTE_C,
  flat: FOLLOW_NOTE_FLAT,
  none: FOLLOW_NOTE_NONE,
};

function state(
  kind: FollowKind,
  extra: Pick<FollowState, "breakTime" | "breakPrice"> = {},
): FollowState {
  return { kind, score: FOLLOW_SCORE[kind], note: FOLLOW_NOTE[kind], ...extra };
}

function closedAfter(bars: Bar[], signalIndex: number): Bar[] {
  return bars.slice(signalIndex + 1).filter((bar) => bar.confirm && !bar.anomaly);
}

function brokeOut(bar: Bar, side: Side, signalHigh: number, signalLow: number): boolean {
  return side === "long" ? bar.close > signalHigh : bar.close < signalLow;
}

function heldSweep(bar: Bar, side: Side, sweepExtreme: number): boolean {
  return side === "long" ? bar.close > sweepExtreme : bar.close < sweepExtreme;
}

function retested(bar: Bar, side: Side, signalHigh: number, signalLow: number): boolean {
  return side === "long" ? bar.low <= signalHigh : bar.high >= signalLow;
}

/**
 * `bars` must be the prepared bars of the signal's own timeframe (signal bar
 * included), ordered by time. `signalIndex` is the index of the signal bar.
 */
export function judgeFollow(
  bars: Bar[],
  signalIndex: number,
  side: Side,
  signalOhlc: [number, number, number, number],
  sweepExtreme: number | undefined,
): FollowState {
  const signalHigh = signalOhlc[1];
  const signalLow = signalOhlc[2];
  if (signalIndex < 0 || signalIndex >= bars.length) return state("none");
  const after = closedAfter(bars, signalIndex);
  if (after.length === 0) return state("none");

  // A: any closed bar breaks the signal candle's high/low. Any later bar
  // counts, not just the immediate next one ("后面只要有K线破信号K高点").
  const breakBar = after.find((bar) => brokeOut(bar, side, signalHigh, signalLow));
  if (breakBar) {
    return state("A", { breakTime: breakBar.time, breakPrice: breakBar.close });
  }

  const next = after[0];
  const guard = sweepExtreme ?? (side === "long" ? signalLow : signalHigh);
  // C: the immediate next closed bar comes back into the signal range but
  // keeps its close on the safe side of the sweep extreme.
  if (heldSweep(next, side, guard) && retested(next, side, signalHigh, signalLow)) {
    // Same retest, but it dragged on for several bars without breaking out:
    // "太墨迹", the lowest non-empty score.
    if (after.length >= 2) return state("flat");
    return state("C");
  }

  // flat: several closed bars later, nothing broke out and everything held.
  if (after.length >= 2 && after.every((bar) => heldSweep(bar, side, guard))) {
    return state("flat");
  }
  return state("none");
}
