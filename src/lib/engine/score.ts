import { LAYER_WEIGHT, type ScanConfig } from "../config";
import type { ScoreParts, Setup } from "../types";

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** 0-100 quality score for one setup. Display and board ordering only. */
/** Keep the documented 0-100 envelope while adding the follow component. */
const LEGACY_WEIGHT = 0.88;

export function scoreParts(setup: Setup, cfg: ScanConfig): ScoreParts {
  const layer = ((LAYER_WEIGHT[setup.layer] / 40) * 35) * LEGACY_WEIGHT;

  let eq = 0;
  if (setup.members.length >= 2) {
    const touches = Math.min(10, (setup.members.length - 2) * 4 + 2);
    const deviation = setup.members.reduce((max, member) => Math.max(max, Math.abs(member.price - setup.eqPrice)), 0);
    const tight = setup.tolerance > 0 ? clamp01(1 - deviation / setup.tolerance) : 0;
    eq = (touches + tight * 5) * LEGACY_WEIGHT;
  } else {
    eq = (setup.wickOk === false ? 3 : setup.wickOk ? 12 : 5) * LEGACY_WEIGHT;
  }

  const depth = setup.sweepExtreme != null ? Math.abs(setup.eqPrice - setup.sweepExtreme) : 0;
  const sweep = setup.atr > 0 ? clamp01(depth / (0.8 * setup.atr)) * 15 * LEGACY_WEIGHT : 0;

  let signal = 0;
  if (setup.signalOhlc) {
    const [open, high, low, close] = setup.signalOhlc;
    const range = high - low;
    if (range > 0) {
      const wick = setup.side === "long" ? Math.min(open, close) - low : high - Math.max(open, close);
      const body = Math.abs(close - open);
      signal = (clamp01(wick / (0.5 * range)) * 0.6 + clamp01(body / (0.5 * range)) * 0.4) * 10 * LEGACY_WEIGHT;
    }
  }

  const xtf = (setup.xtfConfirmed ? 10 : setup.eqDiscovery === "xtf_map" ? 6 : 0) * LEGACY_WEIGHT;
  const freshness = clamp01(1 - (setup.ageBars ?? 0) / Math.max(1, cfg.eqMaxAgeBars)) * 10 * LEGACY_WEIGHT;

  let rr = 0;
  const firstTarget = setup.targets[0]?.price;
  if (firstTarget != null && setup.entry != null && setup.stop != null) {
    const risk = Math.abs(setup.entry - setup.stop);
    const reward = Math.abs(firstTarget - setup.entry);
    if (risk > 0) rr = clamp01(reward / risk / 3) * 5 * LEGACY_WEIGHT;
  }

  // follow + small-timeframe entry grade, capped so the total stays 0-100.
  const follow = Math.min(12, (setup.follow?.score ?? 0) + (setup.entryKind ? { A: 4, B: 8, C: 12 }[setup.entryKind] : 0));
  return { layer, eq, sweep, signal, xtf, freshness, rr, follow };
}

export function scoreSetup(setup: Setup, cfg: ScanConfig): number {
  const parts = scoreParts(setup, cfg);
  const total =
    parts.layer + parts.eq + parts.sweep + parts.signal + parts.xtf + parts.freshness + parts.rr + parts.follow;
  return Math.min(100, Math.round(total));
}

/** All-zero breakdown, used when there is no primary setup. */
export function emptyScoreParts(): ScoreParts {
  return { layer: 0, eq: 0, sweep: 0, signal: 0, xtf: 0, freshness: 0, rr: 0, follow: 0 };
}
