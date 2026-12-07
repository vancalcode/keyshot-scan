import { describe, expect, it } from "vitest";
import { historyOutcomeLabel, loadSignalHistory } from "./signal-history";
import { createMemoryStore, type SignalRecord } from "./store";

function record(overrides: Partial<SignalRecord> = {}): SignalRecord {
  return {
    key: "id|contract|main_1h|long|100|2026-12-07 10:00:00",
    id: "okx.TEST",
    symbol: "TEST",
    contract: "TEST-USDT-SWAP",
    side: "long",
    layer: "主层 · 1小时",
    entry: 101,
    stop: 99,
    targets: [{ price: 105, label: "目标" }],
    signalTime: "2026-12-07 10:00:00",
    openedAt: "2026-12-07 10:05",
    openedAtMs: 1_000,
    lastSeenAtMs: 1_000,
    score: 60,
    status: "closed",
    outcome: "demoted",
    closedAt: "2026-12-07 10:25",
    closedAtMs: 2_000,
    ...overrides,
  };
}

describe("loadSignalHistory", () => {
  it("joins the first-recognised-entry clock by signal key", async () => {
    const store = createMemoryStore();
    await store.upsertJournal(record());
    await store.markEntryFirst([
      { key: record().key, at: "2026-12-07 10:15", atMs: 1_500 },
    ]);

    const [item] = await loadSignalHistory("okx.TEST", store);
    expect(item.entryFirstAt).toBe("2026-12-07 10:15");
    expect(item.entryFirstAtMs).toBe(1_500);
    expect(item.closedAt).toBe("2026-12-07 10:25");
    expect(historyOutcomeLabel(item)).toBe("降级回观察");
  });

  it("excludes the current signal and keeps only this instrument, newest first", async () => {
    const store = createMemoryStore();
    const current = record({ key: "current", openedAtMs: 9_000 });
    const older = record({ key: "older", openedAtMs: 1_000 });
    const newer = record({ key: "newer", openedAtMs: 5_000 });
    const other = record({ key: "other", id: "okx.OTHER", openedAtMs: 8_000 });
    for (const item of [current, older, newer, other]) await store.upsertJournal(item);

    const history = await loadSignalHistory("okx.TEST", store, { skipKey: current.key });
    expect(history.map((item) => item.key)).toEqual(["newer", "older"]);
  });

  it("returns an empty list when nothing has been recorded", async () => {
    const store = createMemoryStore();
    expect(await loadSignalHistory("okx.TEST", store)).toEqual([]);
  });

  it("labels outcomes in plain words without claiming P&L", () => {
    expect(historyOutcomeLabel({ ...record(), status: "active" } as never)).toBe("进行中");
    expect(historyOutcomeLabel({ ...record(), outcome: "stopped" } as never)).toBe("打到止损");
    expect(historyOutcomeLabel({ ...record(), outcome: "target" } as never)).toBe("目标达成");
  });
});
