import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config";
import type { Bar, EqualLevel } from "../types";
import { scanTimeframe, splitEqualsAtBreaks } from "./structure";

function barAt(index: number, low: number, high: number, close: number, open: number): Bar {
  const day = 1 + Math.floor(index / 8);
  const hour = 10 + (index % 8);
  return {
    contract: "TEST",
    timeframe: "60m",
    time: `2026-11-${String(day).padStart(2, "0")} ${String(hour).padStart(2, "0")}:00:00`,
    open,
    high,
    low,
    close,
    volume: 10,
    confirm: true,
    source: "sina",
  };
}

function level(first: number, second: number): EqualLevel {
  return {
    side: "low",
    price: 100,
    members: [
      { time: "a", price: 100, index: first },
      { time: "b", price: 100, index: second },
    ],
    toleranceUsed: 0.5,
    quality: "clear",
    eqTf: "60m",
    structureTf: null,
    discovery: "native",
  };
}

function flat(count: number, low: number): Bar[] {
  return Array.from({ length: count }, (_, index) => barAt(index, low, low + 2, low + 1, low + 1));
}

describe("equal levels split at taken liquidity", () => {
  it("splits two touches separated by a close through the level", () => {
    const bars = flat(20, 100);
    bars[5] = barAt(5, 90, 92, 91, 91); // close 91 < equal low 100
    const segments = splitEqualsAtBreaks([level(2, 10)], bars)[0];
    expect(segments).toHaveLength(2);
    expect(segments[0].members).toHaveLength(1);
    expect(segments[1].members).toHaveLength(1);
  });

  it("keeps a level when a wick dips below but the close stays inside", () => {
    const bars = flat(20, 100);
    bars[5].low = 90; // close stays 101: a sweep, not a broken pool
    const segments = splitEqualsAtBreaks([level(2, 10)], bars)[0];
    expect(segments).toHaveLength(1);
    expect(segments[0].members).toHaveLength(2);
  });

  it("kills a pool on a deep break even without a three-bar reclaim", () => {
    const lows = [
      ...Array(10).fill(105),
      100,
      ...Array(9).fill(104),
      100,
      ...Array(4).fill(103),
      90,
      ...Array(5).fill(96),
      ...Array(9).fill(105),
    ];
    const bars = lows.map((low, index) => barAt(index, low, low + 2, low + 1, low + 1));
    const frame = scanTimeframe(bars, DEFAULT_CONFIG, "60m", "futures_60m");
    const broken = frame.setups.find((setup) => setup.trueBreak);
    expect(broken).toBeTruthy();
    expect(broken?.sweepExtreme).toBe(90);
    expect(broken?.complete).toBe(false);
    // The observation moves to the lowest low after the break, not the dead 100.
    expect(broken?.observation).toBe(96);
  });

  it("does not use a swing that formed after the signal as a target", () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 40; i += 1) {
      let b = barAt(i, 102, 102.4, 102.2, 102.1);
      if (i === 10 || i === 20) b = barAt(i, 100, 100.4, 100.2, 100.1);
      else if (i >= 11 && i <= 25) b = barAt(i, 101, 101.4, 101.2, 101.1);
      else if (i === 26) b = barAt(i, 99.5, 103.2, 103, 100.2);
      else if (i >= 27 && i <= 31) b = barAt(i, 102 + (i - 27), 104 + (i - 27), 103 + (i - 27), 102.5 + (i - 27));
      else if (i === 32) b = barAt(i, 106, 108, 107, 106.5);
      else if (i > 32) b = barAt(i, 100, 100.4, 100.2, 100.1);
      bars.push(b);
    }
    const frame = scanTimeframe(bars, DEFAULT_CONFIG, "60m", "futures_60m");
    const setup = frame.setups.find((item) => item.complete);
    expect(setup).toBeTruthy();
    // 108 only became a swing after the signal, so it cannot be liquidity.
    expect(setup?.targets.some((target) => target.kind === "opposite_liquidity")).toBe(false);
    expect(setup?.targets.every((target) => target.kind === "planned")).toBe(true);
  });

  it("keeps the documented SS2701 pair after the split", () => {
    interface RawBar {
      time: string;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      oi?: number;
    }
    const raw = JSON.parse(
      readFileSync(path.join(process.cwd(), "src/lib/engine/fixtures/ss2701-60m.json"), "utf8"),
    ) as RawBar[];
    const now = Date.parse("2026-12-05T17:37:00+08:00");
    const bars: Bar[] = raw
      .filter((row) => Date.parse(row.time.replace(" ", "T") + "+08:00") <= now + 6 * 3_600_000)
      .map((row) => ({
        contract: "SS2701",
        timeframe: "60m",
        time: row.time,
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
        oi: row.oi,
        confirm: true,
        source: "sina",
      }));
    const frame = scanTimeframe(bars, DEFAULT_CONFIG, "60m", "futures_60m");
    const setup = frame.setups.find((item) => item.complete && item.signalTime === "2026-12-04 22:00:00");
    expect(setup).toBeTruthy();
    expect(setup?.members.map((member) => member.time)).toEqual(["2026-11-30 10:00:00", "2026-12-01 10:00:00"]);
    expect(setup?.eqPrice).toBeCloseTo(13767.5, 1);
    expect(setup?.sweepExtreme).toBe(13740);
  });
});

describe("single-extreme liquidity pools", () => {
  function poolBars(wick: "strong" | "none"): Bar[] {
    const bars: Bar[] = [];
    for (let i = 0; i < 32; i += 1) {
      let b = barAt(i, 105, 105.4, 105.2, 105.1);
      if (i === 10) b = barAt(i, 100, 100.4, 100.2, 100.1);
      else if (i >= 11 && i <= 20) b = barAt(i, 104, 104.4, 104.2, 104.1);
      else if (i === 21 && wick === "strong") b = barAt(i, 99.5, 101.5, 101.2, 101);
      else if (i === 21) b = barAt(i, 99.5, 101.5, 101.4, 99.6);
      else if (i >= 22) b = barAt(i, 103, 103.4, 103.2, 103.1);
      bars.push(b);
    }
    return bars;
  }

  it("lets a single swing become hard when the sweep candle has a wick", () => {
    const frame = scanTimeframe(poolBars("strong"), DEFAULT_CONFIG, "60m", "futures_60m");
    const setup = frame.setups.find((item) => item.eqPrice === 100 && item.complete);
    expect(setup).toBeTruthy();
    expect(setup?.members).toHaveLength(1);
    expect(setup?.wickOk).toBe(true);
    expect(setup?.capColumn).toBeUndefined();
  });

  it("caps a single swing at candidate when the sweep candle has no wick", () => {
    const frame = scanTimeframe(poolBars("none"), DEFAULT_CONFIG, "60m", "futures_60m");
    const setup = frame.setups.find((item) => item.eqPrice === 100 && item.complete);
    expect(setup).toBeTruthy();
    expect(setup?.wickOk).toBe(false);
    expect(setup?.capColumn).toBe("CANDIDATE");
  });

  it("allows a single前低 pool on the daily frame too", () => {
    const frame = scanTimeframe(poolBars("strong"), DEFAULT_CONFIG, "1d", "futures_daily");
    const setup = frame.setups.find((item) => item.eqPrice === 100);
    expect(setup).toBeTruthy();
    expect(setup?.wickOk).toBe(true);
  });
});

describe("stop-touch invalidation", () => {
  it("drops a setup whose stop is traded through even if the close stays inside", () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 32; i += 1) {
      let b = barAt(i, 105, 105.4, 105.2, 105.1);
      if (i === 10) b = barAt(i, 100, 100.4, 100.2, 100.1);
      else if (i >= 11 && i <= 20) b = barAt(i, 104, 104.4, 104.2, 104.1);
      else if (i === 21) b = barAt(i, 99.5, 101.5, 101.2, 101);
      // Dips under the 99.5 signal low (stop 99.46) and closes 99.8, still
      // below the 100 level: no fresh reclaim, so the setup is dead.
      else if (i === 22) b = barAt(i, 99.2, 101.8, 99.8, 100.4);
      else if (i >= 23) b = barAt(i, 103, 103.4, 103.2, 103.1);
      bars.push(b);
    }
    const frame = scanTimeframe(bars, DEFAULT_CONFIG, "60m", "futures_60m");
    const setup = frame.setups.find((item) => item.eqPrice === 100 && item.members.length === 1);
    expect(setup?.invalidated).toBe(true);
    expect(setup?.stopHit).toBe(true);
    expect(setup?.complete).toBe(false);
  });

  it("re-arms the same level when a later bar sweeps deeper and reclaims", () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 32; i += 1) {
      let b = barAt(i, 105, 105.4, 105.2, 105.1);
      if (i === 10) b = barAt(i, 100, 100.4, 100.2, 100.1);
      else if (i >= 11 && i <= 20) b = barAt(i, 104, 104.4, 104.2, 104.1);
      else if (i === 21) b = barAt(i, 99.5, 101.5, 101.2, 101);
      // Deeper sweep at 99.2 that closes 100.5 back above the level: a second
      // signal, not the same dead one. The old code returned the 21:00 signal
      // forever and never saw this.
      else if (i === 22) b = barAt(i, 99.2, 101.8, 100.5, 100.4);
      else if (i >= 23) b = barAt(i, 103, 103.4, 103.2, 103.1);
      bars.push(b);
    }
    const frame = scanTimeframe(bars, DEFAULT_CONFIG, "60m", "futures_60m");
    const setup = frame.setups.find((item) => item.eqPrice === 100 && item.members.length === 1);
    expect(setup?.complete).toBe(true);
    expect(setup?.signalTime).toBe("2026-11-03 16:00:00");
    expect(setup?.sweepExtreme).toBe(99.2);
    expect(setup?.stop).toBeLessThan(99.2);
  });

  it("invalidates when an unclosed bar trades through the stop", () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 32; i += 1) {
      let b = barAt(i, 105, 105.4, 105.2, 105.1);
      if (i === 10) b = barAt(i, 100, 100.4, 100.2, 100.1);
      else if (i >= 11 && i <= 20) b = barAt(i, 104, 104.4, 104.2, 104.1);
      else if (i === 21) b = barAt(i, 99.5, 101.5, 101.2, 101);
      else if (i === 22) b = barAt(i, 100.2, 101.8, 100.5, 100.4); // close stays inside
      else if (i >= 23 && i < 31) b = barAt(i, 103, 103.4, 103.2, 103.1);
      else if (i === 31) b = { ...barAt(i, 99, 101.8, 100.8, 100.7), confirm: false };
      bars.push(b);
    }
    const frame = scanTimeframe(bars, DEFAULT_CONFIG, "60m", "futures_60m");
    const setup = frame.setups.find((item) => item.eqPrice === 100);
    expect(setup?.invalidated).toBe(true);
    expect(setup?.stopHit).toBe(true);
    expect(setup?.complete).toBe(false);
  });
});
