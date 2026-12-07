import type { Bar, Side } from "../types";

/**
 * Confirmation is one bar, not four grades (黄总 2026-12-07):
 * take the closed bar right after the signal candle. If its close has not
 * broken the signal candle's CLOSE, the setup is live and that close is the
 * entry. No A/C/flat grading, no waiting for a breakout, no small-timeframe
 * gate — the smaller timeframe is only used later to refine the fill.
 *
 * `failed` means the next close broke the signal close: the setup is then
 * neither a hard signal nor an entry and drops to the watch column. The stop
 * (the signal candle's wick extreme) is a separate, wider line.
 */
export type FollowKind = "confirmed" | "pending" | "failed";

export interface FollowState {
  kind: FollowKind;
  /** 0-8 for a confirmed bar. The small-timeframe precision adds the rest of 0-12. */
  score: number;
  note: string;
  /** Close of the confirming bar: the default entry price. */
  confirmTime?: string;
  confirmPrice?: number;
}

export const FOLLOW_NOTE_CONFIRMED = "下一根收盘没破信号K收盘 · 可入场";
export const FOLLOW_NOTE_PENDING = "等下一根收盘确认";
export const FOLLOW_NOTE_FAILED = "下一根收盘破了信号K收盘 · 不算确认";

const FOLLOW_SCORE: Record<FollowKind, number> = { confirmed: 8, pending: 0, failed: 0 };
const FOLLOW_NOTE: Record<FollowKind, string> = {
  confirmed: FOLLOW_NOTE_CONFIRMED,
  pending: FOLLOW_NOTE_PENDING,
  failed: FOLLOW_NOTE_FAILED,
};

function state(
  kind: FollowKind,
  extra: Pick<FollowState, "confirmTime" | "confirmPrice"> = {},
): FollowState {
  return { kind, score: FOLLOW_SCORE[kind], note: FOLLOW_NOTE[kind], ...extra };
}

/**
 * `bars` must be the CLOSED bars of the signal's own timeframe (signal bar
 * included), ordered by time, so `signalIndex` is an index in the same array.
 * `signalClose` is the signal candle's close: the confirmation line.
 */
export function judgeFollow(
  bars: Bar[],
  signalIndex: number,
  side: Side,
  signalClose: number,
): FollowState {
  if (signalIndex < 0 || signalIndex >= bars.length) return state("pending");
  const next = bars[signalIndex + 1];
  if (!next || !next.confirm || next.anomaly) return state("pending");
  const broke = side === "long" ? next.close < signalClose : next.close > signalClose;
  if (broke) return state("failed");
  return state("confirmed", { confirmTime: next.time, confirmPrice: next.close });
}
