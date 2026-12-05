import type { Bar, EqualSide, SwingPoint } from "./types";

/** Simple average of the last `period` true ranges. Design doc leaves Wilder vs simple open; SS2701 flat_eps used the simple figure. */
export function atr(bars: Bar[], period: number): number {
  if (bars.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].close;
    const { high, low } = bars[i];
    trs.push(Math.max(high - low, Math.abs(high - prev), Math.abs(low - prev)));
  }
  const slice = trs.slice(-period);
  if (slice.length === 0) return 0;
  return slice.reduce((sum, value) => sum + value, 0) / slice.length;
}

/** EMA. k = 2/(n+1), seed = first close. */
export function ema(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

/**
 * EMA whose seed is the SMA of the first `period` closes, placed at index period-1.
 * Used only by the optional ema_stack definition (design doc 13.2.1).
 */
export function emaSmaSeed(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const out: number[] = new Array(values.length).fill(Number.NaN);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  seed /= period;
  out[period - 1] = seed;
  let prev = seed;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function findSwings(bars: Bar[], left: number, right: number): SwingPoint[] {
  const swings: SwingPoint[] = [];
  for (let i = left; i < bars.length - right; i++) {
    let leftHigh = -Infinity;
    let rightHigh = -Infinity;
    let leftLow = Infinity;
    let rightLow = Infinity;
    for (let j = i - left; j < i; j++) {
      leftHigh = Math.max(leftHigh, bars[j].high);
      leftLow = Math.min(leftLow, bars[j].low);
    }
    for (let j = i + 1; j <= i + right; j++) {
      rightHigh = Math.max(rightHigh, bars[j].high);
      rightLow = Math.min(rightLow, bars[j].low);
    }
    const high = bars[i].high;
    const low = bars[i].low;
    if (high >= leftHigh && high > rightHigh) {
      swings.push({ time: bars[i].time, index: i, price: high, side: "high" });
    }
    if (low <= leftLow && low < rightLow) {
      swings.push({ time: bars[i].time, index: i, price: low, side: "low" });
    }
  }
  return swings;
}

export function swingsOf(swings: SwingPoint[], side: EqualSide): SwingPoint[] {
  return swings.filter((swing) => swing.side === side);
}

export interface Channel {
  active: boolean;
  direction: "up" | "down" | null;
  slope: number;
  std: number;
}

/** OLS on close plus residual-band touches. Heuristic, same filter meaning as section 8.6. */
export function detectChannel(
  bars: Bar[],
  atrValue: number,
  lookback: number,
  minTouches: number,
  stdAtrK: number,
  minDriftAtr: number,
): Channel {
  const empty: Channel = { active: false, direction: null, slope: 0, std: 0 };
  const slice = bars.slice(-lookback);
  const n = slice.length;
  if (n < 20 || atrValue <= 0) return empty;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += slice[i].close;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let varX = 0;
  let cov = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    varX += dx * dx;
    cov += dx * (slice[i].close - meanY);
  }
  if (varX === 0) return empty;
  const slope = cov / varX;
  const intercept = meanY - slope * meanX;
  let rss = 0;
  for (let i = 0; i < n; i++) {
    const residual = slice[i].close - (intercept + slope * i);
    rss += residual * residual;
  }
  const std = Math.sqrt(rss / n);
  const drift = Math.abs(slope) * (n - 1);
  if (drift < minDriftAtr * atrValue) return { active: false, direction: null, slope, std };
  let up = 0;
  let down = 0;
  for (let i = 0; i < n; i++) {
    const mid = intercept + slope * i;
    if (slice[i].high >= mid + std) up += 1;
    if (slice[i].low <= mid - std) down += 1;
  }
  const active = up >= minTouches && down >= minTouches && std < stdAtrK * atrValue;
  return {
    active,
    direction: active ? (slope > 0 ? "up" : "down") : null,
    slope,
    std,
  };
}
