import type { BiasMode, ColumnStatus, LayerName } from "./types";

/**
 * Tunable scan parameters.
 *
 * Hard rules (equal highs/lows, sweep, closed signal candle, no channel fade)
 * are not switches. Numbers below are first-round heuristics from design doc
 * v1.1.1 section 12, unless marked as an adopted rule.
 *
 * Direction filter is implemented and defaults OFF (黄总 2026-12-06).
 * Unadopted tweet rules (R<2 skip, long-wick-only signal, dropping 5m,
 * breakeven changes) are intentionally absent.
 */
export interface ScanConfig {
  swingLeft: number;
  swingRight: number;
  atrPeriod: number;
  eqTolAtrK: number;
  eqTolMinPriceK: number;
  eqTolAtrCapK: number;
  eqMinSepBars: number;
  eqMinSpanBars: number;
  eqMaxAgeBars: number;
  /** No member may sit more than this many bars before the newest member. */
  eqMaxSpanBars: number;
  pierceEpsTolK: number;
  pierceMaxBars: number;
  minSweepDepthTolK: number;
  maxSweepDepthAtrK: number;
  /** Lower/upper wick must cover at least this fraction of the range. */
  signalWickRatio: number;
  /** A single-extreme pool needs this wick at the sweep bar to become a hard signal. */
  extremeWickRatio: number;
  /** Alternate path: a strong body that closes back through the level. */
  signalBodyRatio: number;
  signalExtraBars: number;
  channelLookback: number;
  channelMinTouches: number;
  channelStdAtrK: number;
  /** Net drift over the window below this multiple of ATR is not a channel. */
  channelMinDriftAtr: number;
  requireClosedBar: boolean;
  anomalyFutureHours: number;
  okxBarsLimit: number;
  /** Planned target multiple. Display only — never a skip rule. */
  plannedTargetR: number;
  exhaustAtrK: number;
  exhaustMaxBars: number;
  candidateMaxAtr: number;
  leaveAtr: number;
  usTechMaxHard: number;
  xtfEnabled: boolean;
  xtfContextNearAtrK: number;
  xtfAllowHard: boolean;
  biasFilterEnabled: boolean;
  emaPeriod: number;
  biasMode: BiasMode;
  biasSlopeLookback: number;
  biasFlatSlopeAtrK: number;
  biasCloseBandAtrK: number;
  biasEmaStackPeriods: number[];
  biasMinDailyBars: number;
  biasNeutralPolicy: Extract<ColumnStatus, "WATCH" | "CANDIDATE">;
  /** Verified 2026-12-06: OKX `1D` opens at 00:00 Asia/Shanghai; `1Dutc` opens at 00:00 UTC. */
  okxDailyBarParam: "1D" | "1Dutc";
}

export const DEFAULT_CONFIG: ScanConfig = {
  swingLeft: 4,
  swingRight: 4,
  atrPeriod: 14,
  eqTolAtrK: 0.15,
  eqTolMinPriceK: 0.0005,
  eqTolAtrCapK: 0.28,
  eqMinSepBars: 5,
  // 8, not 10: the design doc's own regression pair (SS2701 11-30/12-01) is 8 bars apart.
  eqMinSpanBars: 8,
  eqMaxAgeBars: 80,
  // Below the 300-bar feed window, so a level cannot span a year of stitched history.
  eqMaxSpanBars: 240,
  pierceEpsTolK: 0.2,
  pierceMaxBars: 3,
  minSweepDepthTolK: 0.15,
  maxSweepDepthAtrK: 1.3,
  signalWickRatio: 0.35,
  extremeWickRatio: 0.3,
  signalBodyRatio: 0.45,
  signalExtraBars: 1,
  channelLookback: 60,
  channelMinTouches: 6,
  channelStdAtrK: 2.2,
  channelMinDriftAtr: 0.35,
  requireClosedBar: true,
  anomalyFutureHours: 6,
  okxBarsLimit: 300,
  plannedTargetR: 2,
  exhaustAtrK: 2.5,
  exhaustMaxBars: 48,
  candidateMaxAtr: 3.5,
  leaveAtr: 6,
  usTechMaxHard: 1,
  xtfEnabled: true,
  xtfContextNearAtrK: 1,
  xtfAllowHard: true,
  biasFilterEnabled: false,
  emaPeriod: 20,
  biasMode: "ema20_slope",
  biasSlopeLookback: 5,
  biasFlatSlopeAtrK: 0.1,
  biasCloseBandAtrK: 0,
  biasEmaStackPeriods: [10, 20, 60],
  biasMinDailyBars: 60,
  biasNeutralPolicy: "WATCH",
  okxDailyBarParam: "1D",
};

/** Relative strength of a setup when several layers disagree. Used by engine ranking and cross-direction suppression. */
export const LAYER_WEIGHT: Record<LayerName, number> = {
  futures_daily: 40,
  main_1h: 30,
  futures_60m: 30,
  xtf: 20,
  fast_15m: 10,
  fast_5m: 5,
};

export function withConfig(patch: Partial<ScanConfig>): ScanConfig {
  return { ...DEFAULT_CONFIG, ...patch };
}
