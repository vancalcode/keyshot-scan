import { describe, expect, it } from "vitest";
import type { Bar, Side } from "../types";
import {
  FOLLOW_NOTE_CONFIRMED,
  FOLLOW_NOTE_FAILED,
  FOLLOW_NOTE_PENDING,
  judgeFollow,
} from "./follow";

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

/** Signal candle: O100 H102 L99.5 C101 — the confirmation line is 101. */
const signalClose = 101;

function run(side: Side, bars: Bar[], level = signalClose) {
  return judgeFollow(bars, 0, side, level);
}

describe("one-bar confirmation against the signal close", () => {
  it("confirms on the next close that holds the signal close", () => {
    const follow = run("long", [bar(0, 102, 99.5, 101), bar(1, 101.8, 100.4, 101.2)]);
    expect(follow.kind).toBe("confirmed");
    expect(follow.note).toBe(FOLLOW_NOTE_CONFIRMED);
    expect(follow.confirmPrice).toBe(101.2);
    expect(follow.confirmTime).toBe("2026-12-07 01:00:00");
    expect(follow.score).toBe(8);
  });

  it("accepts an equal close as holding the line", () => {
    expect(run("long", [bar(0, 102, 99.5, 101), bar(1, 101.5, 100.6, 101)]).kind).toBe("confirmed");
  });

  it("confirms even when the next bar closes through the signal high", () => {
    const follow = run("long", [bar(0, 102, 99.5, 101), bar(1, 103, 100.8, 102.8)]);
    expect(follow.kind).toBe("confirmed");
    expect(follow.confirmPrice).toBe(102.8);
  });

  it("stays pending until a closed bar exists", () => {
    expect(run("long", [bar(0, 102, 99.5, 101)]).kind).toBe("pending");
    const unclosed = run("long", [bar(0, 102, 99.5, 101), bar(1, 101.5, 100, 100.8, false)]);
    expect(unclosed.kind).toBe("pending");
    expect(unclosed.note).toBe(FOLLOW_NOTE_PENDING);
  });

  it("fails when the next close breaks the signal close", () => {
    const follow = run("long", [bar(0, 102, 99.5, 101), bar(1, 101.2, 99.9, 100.8)]);
    expect(follow.kind).toBe("failed");
    expect(follow.note).toBe(FOLLOW_NOTE_FAILED);
    expect(follow.score).toBe(0);
  });

  it("only looks at the next bar: a later recovery does not undo the break", () => {
    const follow = run("long", [
      bar(0, 102, 99.5, 101),
      bar(1, 101.2, 99.9, 100.8),
      bar(2, 103, 100, 102.5),
    ]);
    expect(follow.kind).toBe("failed");
  });

  it("mirrors the rule for short setups", () => {
    const confirmed = judgeFollow(
      [bar(0, 100.5, 98, 99), bar(1, 99.4, 97.8, 98.6)],
      0,
      "short",
      99,
    );
    expect(confirmed.kind).toBe("confirmed");
    const failed = judgeFollow(
      [bar(0, 100.5, 98, 99), bar(1, 100.2, 98.4, 99.6)],
      0,
      "short",
      99,
    );
    expect(failed.kind).toBe("failed");
  });
});
