import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFileStore } from "./store";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "keyshot-store-"));
  file = path.join(dir, "nested", "store.json");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

describe("createFileStore", () => {
  it("creates the parent directory and persists the first write", async () => {
    const store = createFileStore(file);
    await store.setWatchlist({ updatedAt: 1 } as never);
    await settle();
    expect(fs.existsSync(file)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).watchlist).toEqual({ updatedAt: 1 });
  });

  it("reloads signal keys so a restart does not re-notify the same bar", async () => {
    const first = createFileStore(file);
    await first.markSignals(["hard:okx.XAU:2026-12-08 01:00"], "2026-12-08 01:00");
    await settle();

    const second = createFileStore(file);
    const seen = await second.getSignalKeys(["hard:okx.XAU:2026-12-08 01:00", "entry:other"]);
    expect([...seen]).toEqual(["hard:okx.XAU:2026-12-08 01:00"]);
  });

  it("keeps the board and the first-seen entry clock across a reload", async () => {
    const first = createFileStore(file);
    await first.setBoard({ origin: "live", scannedAt: "打卡", title: "t", cutoffNote: "n", rows: [], errors: [] });
    await first.markEntryFirst([{ key: "k1", at: "2026-12-08 01:00", atMs: 1000 }]);
    await settle();

    const second = createFileStore(file);
    expect((await second.getBoard())?.board.rows).toEqual([]);
    expect(await second.getEntryFirst(["k1"])).toEqual({ k1: { at: "2026-12-08 01:00", atMs: 1000 } });
  });

  it("never restores a lock, so a restart cannot wedge the next tick", async () => {
    const first = createFileStore(file);
    expect(await first.acquireLock("tick", 240)).toBe(true);
    await settle();

    const second = createFileStore(file);
    expect(await second.acquireLock("tick", 240)).toBe(true);
  });

  it("starts clean instead of throwing on a corrupt snapshot", async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not json", "utf8");
    const store = createFileStore(file);
    expect(await store.getBoard()).toBeNull();
    await store.setTick({
      at: "2026-12-08 01:00",
      atMs: 1,
      groups: [],
      scanned: 0,
      hard: 0,
      newSignals: 0,
      mailed: 0,
      closed: 0,
      errors: [],
      partial: false,
      durationMs: 0,
      store: "file",
    });
    await settle();
    expect(JSON.parse(fs.readFileSync(file, "utf8")).tick.at).toBe("2026-12-08 01:00");
  });

  it("merges stored notify settings over the defaults", async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, notifySettings: { email: false } }), "utf8");
    const store = createFileStore(file);
    const settings = await store.getNotifySettings();
    expect(settings.email).toBe(false);
    expect(settings.hardSignal).toBe(true);
  });
});
