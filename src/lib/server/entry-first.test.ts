import { describe, expect, it } from "vitest";
import { recordEntryPage, recordEntryRows, stampEntryRows } from "./entry-first";
import { createMemoryStore } from "./store";
import { ssConfirmedMaterialized } from "./test-fixtures";

const FIRST = new Date("2026-12-07T10:00:00+08:00");
const LATER = new Date("2026-12-07T15:00:00+08:00");

describe("first-recognised entry clock", () => {
  it("records the scanner time once and never moves it on later scans", async () => {
    const store = createMemoryStore();
    const { row } = ssConfirmedMaterialized();
    expect(row.column).toBe("ENTRY");
    await recordEntryRows([row], store, FIRST);
    expect(row.entryFirstAt).toBe("2026-12-07 10:00");
    expect(row.entryFirstAtMs).toBe(FIRST.getTime());

    row.entryFirstAt = undefined;
    await recordEntryRows([row], store, LATER);
    expect(row.entryFirstAt).toBe("2026-12-07 10:00");
  });

  it("does not stamp a row that is not on the entry board", async () => {
    const store = createMemoryStore();
    const { row } = ssConfirmedMaterialized();
    const watch = { ...row, column: "WATCH" as const, entryFirstAt: undefined };
    await recordEntryRows([watch], store, FIRST);
    expect(watch.entryFirstAt).toBeUndefined();
  });

  it("stamps a saved row from the store without rewriting its clock", async () => {
    const store = createMemoryStore();
    const { row } = ssConfirmedMaterialized();
    await store.markEntryFirst([{ key: row.signalKey as string, at: "2026-12-07 09:30", atMs: FIRST.getTime() - 30 * 60_000 }]);
    const rendered = { ...row, entryFirstAt: undefined };
    await stampEntryRows([rendered], store);
    expect(rendered.entryFirstAt).toBe("2026-12-07 09:30");
  });

  it("puts the same clock on the detail page", async () => {
    const store = createMemoryStore();
    const { page } = ssConfirmedMaterialized();
    await recordEntryPage(page, store, FIRST);
    expect(page.live.signal?.entryFirstAt).toBe("2026-12-07 10:00");
  });
});
