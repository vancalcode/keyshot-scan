import { describe, expect, it } from "vitest";
import type { Bar, Side } from "../types";
import { FOLLOW_NOTE_NONE, judgeFollow } from "./follow";

function bar(index: number, high: number, low: number, close: number, confirm = true): Bar {
  return {
    contract: "TEST",
    timeframe: "60m",
    time: `2026-12-07 ${String(index).padStart(2, "0")}:00:00`,
    open: close,
    high,
    low,
    close,
    volume: 10,
    confirm,
    source: "sina",
  };
}

const signal: [number, number, number, number] = [100, 102, 99.5, 101];

function run(side: Side, bars: Bar[], sweep = 99.2) {
  return judgeFollow(bars, 0, side, signal, sweep);
}

describe("follow-through", () => {
  it("gives A when a later closed bar breaks the signal high", () => {
    const bars = [
      bar(0, 102, 99.5, 101),
      bar(1, 102.5, 100.5, 102.2),
      bar(2, 103, 101, 102.8),
    ];
    const follow = run("long", bars);
    expect(follow.kind).toBe("A");
    expect(follow.breakPrice).toBe(102.2);
    expect(follow.score).toBeGreaterThan(run("long", [bar(0, 102, 99.5, 101), bar(1, 102, 100, 100.5)]).score);
  });

  it("gives C for a weak retest that holds the sweep extreme", () => {
    const bars = [bar(0, 102, 99.5, 101), bar(1, 101.8, 99.8, 100.4)];
    const follow = run("long", bars);
    expect(follow.kind).toBe("C");
    expect(follow.score).toBeGreaterThan(0);
  });

  it("gives flat for several bars that never break out", () => {
    const bars = [
      bar(0, 102, 99.5, 101),
      bar(1, 101.6, 100, 100.8),
      bar(2, 101.7, 100.2, 100.9),
      bar(3, 101.5, 100.4, 100.7),
    ];
    expect(run("long", bars).kind).toBe("flat");
  });

  it("gives none with no closed bar after the signal", () => {
    const bars = [bar(0, 102, 99.5, 101), bar(1, 103, 99, 102.5, false)];
    const follow = run("long", bars);
    expect(follow.kind).toBe("none");
    expect(follow.note).toBe(FOLLOW_NOTE_NONE);
  });

  it("mirrors the rules for short setups", () => {
    const shortSignal: [number, number, number, number] = [100, 100.5, 98, 99];
    const bars = [bar(0, 100.5, 98, 99), bar(1, 99.8, 97.5, 97.8)];
    expect(judgeFollow(bars, 0, "short", shortSignal, 100.8).kind).toBe("A");
  });

  it("ranks A above C above flat above none", () => {
    const a = run("long", [bar(0, 102, 99.5, 101), bar(1, 103, 100, 102.5)]);
    const c = run("long", [bar(0, 102, 99.5, 101), bar(1, 101.8, 99.8, 100.4)]);
    const flat = run("long", [
      bar(0, 102, 99.5, 101),
      bar(1, 101.6, 100, 100.8),
      bar(2, 101.7, 100.2, 100.9),
      bar(3, 101.5, 100.4, 100.7),
    ]);
    const none = run("long", [bar(0, 102, 99.5, 101)]);
    expect(a.score).toBeGreaterThan(c.score);
    expect(c.score).toBeGreaterThan(flat.score);
    expect(flat.score).toBeGreaterThan(none.score);
  });
});
