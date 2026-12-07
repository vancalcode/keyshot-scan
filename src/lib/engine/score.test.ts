import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config";
import type { Setup } from "../types";
import { emptyScoreParts, scoreParts, scoreSetup } from "./score";

function setup(patch: Partial<Setup> = {}): Setup {
  return {
    side: "long",
    layer: "futures_60m",
    eqPrice: 100,
    members: [
      { time: "2026-12-01 10:00", price: 100 },
      { time: "2026-12-02 10:00", price: 100.1 },
    ],
    tolerance: 0.5,
    complete: true,
    eqTf: "60m",
    structureTf: null,
    eqDiscovery: "native",
    bias: "off",
    targets: [{ price: 110, label: "目标", kind: "opposite_liquidity" }],
    atr: 2,
    entry: 101,
    stop: 99,
    sweepExtreme: 99.2,
    signalTime: "2026-12-03 10:00",
    signalOhlc: [100.2, 102, 99.2, 101.8],
    ageBars: 2,
    ...patch,
  };
}

describe("setup score", () => {
  it("stays inside 0-100 and matches the rounded component sum", () => {
    const parts = scoreParts(setup(), DEFAULT_CONFIG);
    const total = scoreSetup(setup(), DEFAULT_CONFIG);
    expect(total).toBeGreaterThanOrEqual(0);
    expect(total).toBeLessThanOrEqual(100);
    const sum =
      parts.layer + parts.eq + parts.sweep + parts.signal + parts.xtf + parts.freshness + parts.rr + parts.follow;
    expect(total).toBe(Math.round(sum));
  });

  it("ranks the higher timeframe above the faster one", () => {
    const daily = scoreSetup(setup({ layer: "futures_daily" }), DEFAULT_CONFIG);
    const hourly = scoreSetup(setup({ layer: "futures_60m" }), DEFAULT_CONFIG);
    const fast = scoreSetup(setup({ layer: "fast_15m" }), DEFAULT_CONFIG);
    expect(daily).toBeGreaterThan(hourly);
    expect(hourly).toBeGreaterThan(fast);
  });

  it("rewards cross-timeframe confirmation and freshness", () => {
    const confirmed = scoreSetup(setup({ xtfConfirmed: true }), DEFAULT_CONFIG);
    const native = scoreSetup(setup(), DEFAULT_CONFIG);
    expect(confirmed - native).toBeCloseTo(8.8, 0);

    const fresh = scoreSetup(setup({ ageBars: 0 }), DEFAULT_CONFIG);
    const stale = scoreSetup(setup({ ageBars: 80 }), DEFAULT_CONFIG);
    expect(fresh).toBeGreaterThan(stale);
  });

  it("treats a wicked single pool better than a body-only one", () => {
    const single = (wickOk: boolean) =>
      scoreSetup(setup({ members: [{ time: "2026-12-01 10:00", price: 100 }], wickOk }), DEFAULT_CONFIG);
    expect(single(true)).toBeGreaterThan(single(false));
  });

  it("scales the reward/risk component up to 3R", () => {
    const at2R = scoreParts(setup({ targets: [{ price: 105, label: "目标", kind: "opposite_liquidity" }] }), DEFAULT_CONFIG).rr;
    const at3R = scoreParts(setup({ targets: [{ price: 107, label: "目标", kind: "opposite_liquidity" }] }), DEFAULT_CONFIG).rr;
    expect(at2R).toBeCloseTo(2.93, 1);
    expect(at3R).toBeCloseTo(4.4, 1);
  });

  it("returns an all-zero breakdown when there is no setup", () => {
    const parts = emptyScoreParts();
    expect(Object.values(parts).every((value) => value === 0)).toBe(true);
  });
});
