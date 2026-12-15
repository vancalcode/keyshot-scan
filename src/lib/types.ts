/** Domain types for the Keyshotvv scanner. Field meanings follow design doc v1.1.1. */

export type ColumnStatus =
  | "HARD_SIGNAL"
  | "ENTRY"
  | "CANDIDATE"
  | "WATCH"
  | "NO_STRUCTURE"
  | "NO_DATA";

/** How a hard signal ended, for the review journal. */
export type SignalOutcome = "stopped" | "invalidated" | "target" | "broken" | "demoted";

/** Component breakdown of the 0-100 setup score, for display and tuning. */
export interface ScoreParts {
  /** 0-35, layer weight (daily > 1H/60m > xtf > 15m > 5m). */
  layer: number;
  /** 0-15, equal-level touches and tightness (single pool: wick quality). */
  eq: number;
  /** 0-15, sweep depth relative to ATR. */
  sweep: number;
  /** 0-10, signal candle wick/body. */
  signal: number;
  /** 0-10, cross-timeframe confirmation. */
  xtf: number;
  /** 0-10, how fresh the level is. */
  freshness: number;
  /** 0-5, reward/risk to the first target. */
  rr: number;
  /** 0-12, one-bar confirmation plus the small-timeframe fill precision. */
  follow: number;
}

export type Side = "long" | "short";
export type EqualSide = "high" | "low";
export type Timeframe = "1d" | "4H" | "1H" | "60m" | "15m" | "5m";
export type Venue = "DCE" | "SHFE" | "CZCE" | "INE" | "GFEX" | "OKX" | "SSE" | "SZSE" | "BSE" | "YAHOO";
export type MarketGroup = "futures" | "a_share" | "us" | "crypto" | "metals" | "fx";
export type AShareBoard = "主板" | "创业板" | "科创板" | "北交所";
export type BiasDirection = "bull" | "bear" | "neutral" | "unknown" | "off";
export type BiasMode = "ema20_slope" | "ema_stack";
export type DataOrigin = "snapshot" | "live";
export type BarSource = "okx" | "sina" | "yahoo";

export type LayerName =
  | "main_1h"
  | "futures_60m"
  | "futures_daily"
  | "fast_15m"
  | "fast_5m"
  | "xtf";

export interface Instrument {
  id: string;
  name: string;
  venue: Venue;
  kind: "futures" | "okx_swap" | "a_share" | "yahoo";
  root: string;
  priority: "core" | "conditional" | "user_override";
  relatedGroup?: string;
  notes?: string;
  /** A-share board, used only for display/risk notes. */
  board?: AShareBoard;
  /** Snapshot-time contract. Live scans may replace it. */
  snapshotContract: string;
  contractQuality: "main" | "degraded";
  okxInstId?: string;
  /** Extra Yahoo symbols tried when `snapshotContract` has no intraday bars. */
  yahooFallbacks?: string[];
  /** Set on user-added instruments so the board group is explicit. */
  marketGroup?: MarketGroup;
}

export interface Bar {
  contract: string;
  timeframe: Timeframe;
  /** Asia/Shanghai. Daily is YYYY-MM-DD; intraday is YYYY-MM-DD HH:mm:ss. */
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oi?: number;
  confirm: boolean;
  anomaly?: boolean;
  source: BarSource;
}

export interface SwingPoint {
  time: string;
  index: number;
  price: number;
  side: EqualSide;
}

export interface EqualLevel {
  side: EqualSide;
  price: number;
  members: { time: string; price: number; index: number }[];
  toleranceUsed: number;
  quality: "clear" | "messy";
  eqTf: Timeframe;
  structureTf?: Timeframe | null;
  discovery: "native" | "xtf_map";
}

export interface TargetLevel {
  price: number;
  label: string;
  kind: "opposite_liquidity" | "planned";
}

export interface Setup {
  side: Side;
  layer: LayerName;
  eqPrice: number;
  members: { time: string; price: number }[];
  tolerance: number;
  sweepExtreme?: number;
  sweepTime?: string;
  signalTime?: string;
  signalOhlc?: [number, number, number, number];
  complete: boolean;
  missing?: "sweep" | "signal";
  filtered?: "channel_no_fade" | "bias_counter";
  exhausted?: boolean;
  invalidated?: boolean;
  /** Invalidated because price traded through the stop, not because a close broke the sweep extreme. */
  stopHit?: boolean;
  trueBreak?: boolean;
  /** A target that existed at the signal has since been traded through. */
  targetRealized?: boolean;
  /** Single-extreme pool: whether the sweep candle carried a clear wick. */
  wickOk?: boolean;
  eqTf: Timeframe;
  structureTf?: Timeframe | null;
  eqDiscovery: "native" | "xtf_map";
  xtfConfirmed?: boolean;
  bias: BiasDirection;
  biasStateNote?: string;
  capColumn?: ColumnStatus | null;
  entry?: number;
  stop?: number;
  observation?: number;
  targets: TargetLevel[];
  invalidateText?: string;
  atr: number;
  ageBars?: number;
  /** One-bar confirmation: `confirmed` promotes to the entry board. */
  follow?: import("./engine/follow").FollowState;
  /** Small-timeframe fill refinement C > B > A. Display/score only. */
  entryKind?: import("./engine/entry").EntryKind;
  entryTf?: Timeframe;
  /** Bar time of the fill candle (on `entryTf`, or the confirming bar's frame). */
  entryTime?: string;
}

/**
 * A closed hard signal, flattened for the page cache and for e-mail dedupe.
 * `key` is stable while the same signal candle and contract stay the same.
 */
export interface SignalSnapshot {
  key: string;
  layer: LayerName;
  side: Side;
  eqPrice: number;
  eqTf: Timeframe;
  structureTf?: Timeframe | null;
  eqDiscovery: "native" | "xtf_map";
  sweepExtreme?: number;
  sweepTime?: string;
  signalTime?: string;
  signalOhlc?: [number, number, number, number];
  entry?: number;
  stop?: number;
  targets: TargetLevel[];
  invalidate?: string;
  atr: number;
  /** Shanghai wall clock when this scanner first saw the signal on the entry board. */
  entryFirstAt?: string;
  entryFirstAtMs?: number;
  follow?: import("./engine/follow").FollowState;
  entryKind?: import("./engine/entry").EntryKind;
  entryTf?: Timeframe;
  entryTime?: string;
}

export interface DirectionBias {
  contract: string;
  tf: "1d";
  asOfBar: string | null;
  direction: BiasDirection;
  emaPeriod: number;
  emaLast?: number;
  closeLast?: number;
  emaSlope?: number;
  atrDaily?: number;
  flatEps?: number;
  mode: BiasMode;
  reason?: string;
  /** True when this value was applied to column assignment. */
  applied: boolean;
}

export interface ChartMarker {
  time: string;
  position: "aboveBar" | "belowBar";
  text: string;
  kind: "eq" | "sweep" | "signal" | "entry";
}

export interface PriceLine {
  price: number;
  title: string;
  kind: "eq" | "entry" | "observation" | "stop" | "target";
  planned?: boolean;
}

export interface ChartLevels {
  lines: PriceLine[];
  markers: ChartMarker[];
  /** Timeframe the signal was found on. Lines still draw on other timeframes. */
  sourceTf?: Timeframe;
  /** Smaller timeframe that owns the refined fill; its chart shows the entry too. */
  entryTf?: Timeframe;
}

export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface WorkbenchRow {
  id: string;
  symbol: string;
  contract: string;
  venue: Venue;
  column: ColumnStatus;
  layer: string;
  sideLabel: string;
  side: Side | null;
  summary: string;
  invalidate: string;
  nextAction: string;
  lastLabel: string;
  /** Exchange timestamp of the displayed quote, when we have one. */
  quoteAtMs?: number;
  /** Stable id of the hard signal on this row, when there is one. */
  signalKey?: string;
  /** True when this row is the frozen 12-05 snapshot, not a live scan. */
  staleSnapshot?: boolean;
  /** Shanghai wall clock when this scanner first saw this signal in ENTRY. */
  entryFirstAt?: string;
  entryFirstAtMs?: number;
  /** Engine rank of the primary setup; higher sits higher in the board. */
  score?: number;
  /** Component breakdown behind `score`. */
  scoreParts?: ScoreParts;
  /** Why a hard signal left the hard column, when it did. */
  outcome?: SignalOutcome;
  marketGroup?: MarketGroup;
  board?: AShareBoard;
  tags: string[];
  priority: Instrument["priority"];
  relatedGroup?: string;
  contractQuality: "main" | "degraded";
  biasLabel: string;
  biasNote: string;
  sourceNote: string;
  error?: string;
}

export interface BoardSnapshot {
  origin: DataOrigin;
  scannedAt: string;
  title: string;
  cutoffNote: string;
  rows: WorkbenchRow[];
  errors: string[];
}
