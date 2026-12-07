import { describe, expect, it } from "vitest";
import { PAGE_FRESH_MS, PAGE_TTL_MS, readCachedPage, writeCachedPage } from "./pages";
import { createMemoryStore } from "./store";
import { ssMaterialized } from "./test-fixtures";

describe("memory store", () => {
  it("round-trips the board, pages and watchlist", async () => {
    const store = createMemoryStore();
    const { page, row } = ssMaterialized();
    const board = {
      origin: "live" as const,
      scannedAt: "2026-12-07 10:00",
      title: "后台扫描",
      cutoffNote: "",
      rows: [row],
      errors: [],
    };
    await store.setBoard(board);
    await store.putPages(new Map([[page.id, page]]));
    await store.setWatchlist({ removedIds: ["fut.JD"], added: [], updatedAt: 42 });

    expect((await store.getBoard())?.board.rows[0].id).toBe(page.id);
    expect((await store.getPage(page.id))?.page.symbol).toBe(page.symbol);
    expect((await store.getWatchlist())?.removedIds).toEqual(["fut.JD"]);
  });

  it("remembers signal keys so the same bar is not mailed twice", async () => {
    const store = createMemoryStore();
    expect(await store.getSignalKeys(["a", "b"])).toEqual(new Set());
    await store.markSignals(["a"], "2026-12-07 10:00");
    expect(await store.getSignalKeys(["a", "b"])).toEqual(new Set(["a"]));
  });

  it("holds one tick lock at a time", async () => {
    const store = createMemoryStore();
    expect(await store.acquireLock("tick", 60)).toBe(true);
    expect(await store.acquireLock("tick", 60)).toBe(false);
    await store.releaseLock("tick");
    expect(await store.acquireLock("tick", 60)).toBe(true);
  });

  it("counts mail per day", async () => {
    const store = createMemoryStore();
    expect(await store.incrMailCount("20261207")).toBe(1);
    expect(await store.incrMailCount("20261207")).toBe(2);
  });
});

describe("instrument page cache", () => {
  it("serves a page written this tick", async () => {
    const store = createMemoryStore();
    const { page } = ssMaterialized();
    const fresh = { ...page, fetchedAtMs: Date.now() };
    await writeCachedPage(fresh, store);
    const cached = await readCachedPage(fresh.id, fresh.contract, store);
    expect(cached?.page.symbol).toBe(fresh.symbol);
    expect(cached?.stale).toBe(false);
  });

  it("marks a page older than a minute stale but still serves it", async () => {
    const store = createMemoryStore();
    const { page } = ssMaterialized();
    const old = { ...page, fetchedAtMs: Date.now() - PAGE_FRESH_MS - 1_000 };
    await writeCachedPage(old, store);
    const cached = await readCachedPage(old.id, old.contract, store);
    expect(cached?.stale).toBe(true);
  });

  it("ignores an expired page or a different contract", async () => {
    const store = createMemoryStore();
    const { page } = ssMaterialized();
    await writeCachedPage({ ...page, fetchedAtMs: Date.now() - PAGE_TTL_MS - 1_000 }, store);
    expect(await readCachedPage(page.id, page.contract, store)).toBeNull();

    await writeCachedPage({ ...page, fetchedAtMs: Date.now() }, store);
    expect(await readCachedPage(page.id, "SS2705", store)).toBeNull();
    expect(await readCachedPage(page.id, page.contract, store)).not.toBeNull();
  });
});

describe("archive snapshots", () => {
  it("writes once and never changes a frozen record", async () => {
    const store = createMemoryStore();
    const base = {
      key: "sig|one",
      id: "fut.SS",
      symbol: "不锈钢",
      contract: "SS2701",
      side: "long",
      layer: "futures_60m",
      entry: 13790,
      stop: 13730,
      targets: [{ price: 13995, label: "目标" }],
      openedAt: "2026-12-07 10:00",
      closedAt: "2026-12-07 11:00",
      closedAtMs: 1000,
      outcome: "target" as const,
      score: 80,
    };
    await store.addArchive(base);
    await store.addArchive({ ...base, entry: 1, outcome: "stopped", closedAtMs: 9999 });
    const all = await store.getArchive();
    expect(all).toHaveLength(1);
    expect(all[0].entry).toBe(13790);
    expect(all[0].outcome).toBe("target");
  });
});
