import { describe, expect, it } from "vitest";
import type { Bar } from "../types";
import { ENTRY_SCORE, findEntry, frameAlias, smallerTimeframe } from "./entry";

function bar(time: string, high: number, low: number, close: number): Bar {
  return {
    contract: "TEST",
    timeframe: "15m",
    time: `2026-12-07 ${time}:00`,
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
const confirmTime = "2026-12-07 09:00:00";
const stop = 3290;

function run(bars: Bar[], side: "long" | "short" = "long", closeBy = confirmTime) {
  return findEntry(bars, "15m", side, signal, signalTime, closeBy, stop);
}

describe("entry refinement inside the confirmation window", () => {
  it("maps each timeframe to its next smaller one, including the 1H label", () => {
    expect(smallerTimeframe("1d")).toBe("60m");
    expect(smallerTimeframe("4H")).toBe("15m");
    expect(smallerTimeframe("1H")).toBe("15m");
    expect(smallerTimeframe("60m")).toBe("15m");
    expect(smallerTimeframe("15m")).toBe("5m");
    expect(smallerTimeframe("5m")).toBeNull();
    expect(frameAlias("1H")).toBe("60m");
    expect(frameAlias("60m")).toBe("1H");
  });

  it("picks A when the only small bar closes through the signal high", () => {
    const entry = run([bar("08:15", 3340, 3320, 3338)]);
    expect(entry?.kind).toBe("A");
    expect(entry?.price).toBe(3338);
    expect(entry?.score).toBe(ENTRY_SCORE.A);
  });

  it("prefers B over A when price comes back inside the signal range", () => {
    const entry = run([bar("08:15", 3340, 3320, 3338), bar("08:30", 3332, 3300, 3310)]);
    expect(entry?.kind).toBe("B");
    expect(entry?.price).toBe(3310);
    expect(entry?.score).toBe(ENTRY_SCORE.B);
  });

  it("prefers C when the small frame sweeps its own low and closes back", () => {
    const entry = run([bar("08:15", 3336, 3320, 3330), bar("08:30", 3330, 3310, 3325)]);
    expect(entry?.kind).toBe("C");
    expect(entry?.price).toBe(3325);
    expect(entry?.score).toBe(ENTRY_SCORE.C);
  });

  it("ignores bars after the confirming close", () => {
    expect(run([bar("09:15", 3336, 3320, 3330), bar("09:30", 3330, 3310, 3325)])).toBeNull();
  });

  it("returns null when the window is empty", () => {
    expect(run([])).toBeNull();
  });

  it("rejects a washout that closes on the wrong side of the stop", () => {
    // Bar 2 reclaims the 3280 prior low but closes at 3285, under the 3290 stop.
    const entry = run([bar("08:15", 3300, 3280, 3290), bar("08:30", 3298, 3270, 3285)]);
    expect(entry).toBeNull();
  });

  it("mirrors C for short setups", () => {
    const shortSignal: [number, number, number, number] = [3300, 3305, 3270, 3275];
    const bars = [bar("08:15", 3290, 3268, 3280), bar("08:30", 3294, 3272, 3283)];
    const entry = findEntry(bars, "15m", "short", shortSignal, signalTime, confirmTime, 3310);
    expect(entry?.kind).toBe("C");
    expect(entry?.price).toBe(3283);
  });
});
