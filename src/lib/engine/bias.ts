import type { ScanConfig } from "../config";
import { atr, ema, emaSmaSeed } from "../indicators";
import type { Bar, BiasDirection, DirectionBias, Setup, Side } from "../types";

export interface BiasComputation extends DirectionBias {
  applied: boolean;
}

function base(contract: string, cfg: ScanConfig, applied: boolean, direction: BiasDirection, extra: Partial<DirectionBias> = {}): BiasComputation {
  return {
    contract,
    tf: "1d",
    asOfBar: null,
    direction,
    emaPeriod: cfg.emaPeriod,
    mode: cfg.biasMode,
    applied,
    ...extra,
  };
}

/**
 * Daily EMA20 / stack direction.
 * When the filter is off, direction is `off` for column logic. Call
 * `computeBias({ ...cfg, biasFilterEnabled: true })` for the reference note.
 */
export function computeBias(
  daily: Bar[],
  cfg: ScanConfig,
  contract: string,
  signalTimeMs?: number,
): BiasComputation {
  const closed = daily.filter((bar) => {
    if (!bar.confirm || bar.anomaly) return false;
    if (signalTimeMs == null) return true;
    const closeMs = bar.time.length <= 10
      ? Date.parse(`${bar.time.slice(0, 10)}T15:00:00+08:00`)
      : Date.parse(bar.time.replace(" ", "T") + "+08:00");
    return closeMs <= signalTimeMs;
  });

  if (!cfg.biasFilterEnabled) {
    return base(contract, cfg, false, "off", { reason: "bias_filter_enabled=false" });
  }
  if (closed.length < cfg.biasMinDailyBars) {
    return base(contract, cfg, true, "unknown", {
      reason: "insufficient_daily_bars",
      asOfBar: closed.at(-1)?.time.slice(0, 10) ?? null,
    });
  }

  const closes = closed.map((bar) => bar.close);
  const atrDaily = atr(closed, cfg.atrPeriod);
  const asOfBar = closed[closed.length - 1].time.slice(0, 10);
  const closeLast = closes[closes.length - 1];

  if (cfg.biasMode === "ema_stack") {
    const [fastP, midP, slowP] = cfg.biasEmaStackPeriods;
    const fast = emaSmaSeed(closes, fastP).at(-1);
    const mid = emaSmaSeed(closes, midP).at(-1);
    const slow = emaSmaSeed(closes, slowP).at(-1);
    let direction: BiasDirection = "neutral";
    if (
      fast != null && mid != null && slow != null &&
      Number.isFinite(fast) && Number.isFinite(mid) && Number.isFinite(slow)
    ) {
      if (fast > mid && mid > slow && closeLast > mid) direction = "bull";
      else if (fast < mid && mid < slow && closeLast < mid) direction = "bear";
    }
    return base(contract, cfg, true, direction, {
      asOfBar,
      closeLast,
      emaLast: mid,
      atrDaily,
      reason: direction === "neutral" ? "ema_stack_not_aligned" : undefined,
    });
  }

  const series = ema(closes, cfg.emaPeriod);
  const emaLast = series[series.length - 1];
  const slopeIndex = series.length - 1 - cfg.biasSlopeLookback;
  const emaSlope = slopeIndex >= 0 ? emaLast - series[slopeIndex] : 0;
  const flatEps = cfg.biasFlatSlopeAtrK * atrDaily;
  const band = cfg.biasCloseBandAtrK * atrDaily;
  let direction: BiasDirection = "neutral";
  if (closeLast > emaLast + band && emaSlope > flatEps) direction = "bull";
  else if (closeLast < emaLast - band && emaSlope < -flatEps) direction = "bear";
  return base(contract, cfg, true, direction, {
    asOfBar,
    emaLast,
    closeLast,
    emaSlope,
    atrDaily,
    flatEps,
    reason: direction === "neutral" ? "ema20_flat_or_mixed" : undefined,
  });
}

export function referenceBias(daily: Bar[], cfg: ScanConfig, contract: string): BiasComputation {
  return computeBias(daily, { ...cfg, biasFilterEnabled: true }, contract);
}

export function applyBias(setup: Setup, bias: DirectionBias, policy: "WATCH" | "CANDIDATE"): Setup {
  const next: Setup = { ...setup, bias: bias.direction, capColumn: setup.capColumn ?? null };
  if (!bias.applied || bias.direction === "off") return next;
  if (bias.direction === "neutral" || bias.direction === "unknown") {
    next.capColumn = policy;
    next.biasStateNote = bias.direction === "unknown" ? "bias_unknown" : "bias_neutral";
    return next;
  }
  const counter =
    (bias.direction === "bull" && setup.side === "short") ||
    (bias.direction === "bear" && setup.side === "long");
  if (counter) {
    next.filtered = "bias_counter";
    next.biasStateNote = "bias_counter";
  }
  return next;
}

export function impliedSideFromEq(side: "high" | "low"): Side {
  return side === "low" ? "long" : "short";
}
