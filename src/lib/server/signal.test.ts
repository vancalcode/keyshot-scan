import { describe, expect, it } from "vitest";
import { signalSnapshotOf } from "../market/present";
import { SS, ssAnalysis } from "./test-fixtures";

describe("hard signal identity", () => {
  it("keys the same signal candle the same way every tick", () => {
    const first = signalSnapshotOf(SS, "SS2701", ssAnalysis());
    const second = signalSnapshotOf(SS, "SS2701", ssAnalysis());
    expect(first).not.toBeNull();
    expect(first?.key).toBe(second?.key);
    expect(first?.key).toContain(SS.id);
    expect(first?.key).toContain("SS2701");
    expect(first?.signalTime).toBe("2026-12-04 22:00:00");
    expect(first?.side).toBe("long");
    expect(first?.entry).toBe(13790);
  });

  it("treats a rolled contract or a new signal candle as a new signal", () => {
    const base = signalSnapshotOf(SS, "SS2701", ssAnalysis());
    const rolled = signalSnapshotOf(SS, "SS2705", ssAnalysis());
    expect(rolled?.key).not.toBe(base?.key);

    const analysis = ssAnalysis();
    const nextBar = { ...analysis, primary: { ...analysis.primary!, signalTime: "2026-12-05 10:00:00" } };
    expect(signalSnapshotOf(SS, "SS2701", nextBar)?.key).not.toBe(base?.key);
  });

  it("only describes hard signals", () => {
    const analysis = { ...ssAnalysis(), column: "CANDIDATE" as const };
    expect(signalSnapshotOf(SS, "SS2701", analysis)).toBeNull();
  });
});
