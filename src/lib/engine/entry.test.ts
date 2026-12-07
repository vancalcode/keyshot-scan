import { describe, expect, it } from "vitest";
import type { Bar } from "../types";
import { ENTRY_SCORE, findEntry, smallerTimeframe } from "./entry";

function bar(index: number, high: number, low: number, close: number): Bar {
  return {
    contract: "TEST",
    timeframe: "15m",
    time: `2026-12-07 ${String(index).padStart(2, "0")}:00:00`,
    open: close,
    high,
    low,
    close,
    volume: 10,
    confirm: true,
    source: "sina",
  };
}

const signal: [number, number, number, number] = [3300, 3335, 3295, 3330];
const signalTime = "2026-12-07 08:00:00";

function run(bars: Bar[]) {
  return findEntry(bars, "15m", "long", signal, signalTime);
}

describe("entry point on the smaller timeframe", () => {
  it("maps each timeframe to its next smaller one", () => {
    expect(smallerTimeframe("1d")).toBe("60m");
    expect(smallerTimeframe("60m")).toBe("15m");
    expect(smallerTimeframe("15m")).toBe("5m");
    expect(smallerTimeframe("5m")).toBeNull();
  });

  it("picks A when the first bar just closes through the signal high", () => {
    const entry = run([bar(9, 3340, 3320, 3338)]);
    expect(entry?.kind).toBe("A");
    expect(entry?.price).toBe(3338);
  });

  it("prefers B over A when price pulls back into the signal range and holds", () => {
    const entry = run([bar(9, 3340, 3320, 3338), bar(10, 3332, 3300, 3310)]);
    expect(entry?.kind).toBe("B");
    expect(entry?.score).toBe(ENTRY_SCORE.B);
  });

  it("prefers C over B and A when the small frame sweeps and reclaims the prior low", () => {
    const entry = run([
      bar(9, 3340, 3320, 3338),
      bar(10, 3332, 3300, 3310),
      bar(11, 3336, 3288, 3334), // sweeps signal low 3295, closes back above
    ]);
    expect(entry?.kind).toBe("C");
    expect(entry?.score).toBe(ENTRY_SCORE.C);
  });

  it("returns null when there is no closed bar after the signal", () => {
    const bars = [bar(9, 3340, 3320, 3338)];
    bars[0].confirm = false;
    expect(run(bars)).toBeNull();
  });

  it("mirrors C for short setups", () => {
    const shortSignal: [number, number, number, number] = [3300, 3305, 3270, 3275];
    const bars = [
      bar(9, 3290, 3265, 3270),
      bar(10, 3308, 3280, 3300), // sweeps signal high 3305? no -> below; explicit below
      bar(11, 3312, 3260, 3307), // sweeps 3305 and closes back below
    ];
    const entry = findEntry(bars, "15m", "short", shortSignal, signalTime);
    expect(entry?.kind).toBe("C");
  });
});
