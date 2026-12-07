import { describe, expect, it, vi } from "vitest";
import type { InstrumentPageData, ScanPayload } from "../market/present";
import type { WorkbenchRow } from "../types";
import { createMemoryStore } from "./store";
import { runTick } from "./tick";
import { ssConfirmedMaterialized } from "./test-fixtures";

const MONDAY_MORNING = new Date("2026-12-07T10:00:00+08:00");

function payloadOf(page: InstrumentPageData, row: WorkbenchRow): ScanPayload {
  return {
    board: {
      origin: "live",
      scannedAt: "2026-12-07 10:00",
      title: "后台扫描",
      cutoffNote: "",
      rows: [row],
      errors: [],
    },
    pages: new Map([[page.id, page]]),
  };
}

function noDataPage(page: InstrumentPageData): InstrumentPageData {
  return { ...page, live: { ...page.live, column: "NO_DATA", columnLabel: "缺数据", signal: null } };
}

describe("background tick", () => {
  it("mails a new hard signal once, then stays quiet on the same bar", async () => {
    const store = createMemoryStore();
    const { row, page } = ssConfirmedMaterialized();
    const scan = vi.fn(async () => payloadOf(page, row));
    const mailer = vi.fn(async () => ({ ok: true }));

    const first = await runTick({ now: MONDAY_MORNING, store, scan, mailer });
    expect(first.mailed).toBe(1);
    expect(first.newSignals).toBe(1);
    expect(mailer).toHaveBeenCalledTimes(1);
    expect(await store.getSignalKeys([page.live.signal!.key])).toEqual(new Set([page.live.signal!.key]));

    const second = await runTick({ now: MONDAY_MORNING, store, scan, mailer });
    expect(second.mailed).toBe(0);
    expect(second.newSignals).toBe(0);
    expect(mailer).toHaveBeenCalledTimes(1);
  });

  it("mails again when a new signal candle appears", async () => {
    const store = createMemoryStore();
    const { row, page } = ssConfirmedMaterialized();
    const mailer = vi.fn(async () => ({ ok: true }));
    await runTick({ now: MONDAY_MORNING, store, scan: async () => payloadOf(page, row), mailer });

    const signal = page.live.signal!;
    const nextBar: InstrumentPageData = {
      ...page,
      live: { ...page.live, signal: { ...signal, key: `${signal.key}|2026-12-05 10:00:00`, signalTime: "2026-12-05 10:00:00" } },
    };
    const result = await runTick({ now: MONDAY_MORNING, store, scan: async () => payloadOf(nextBar, row), mailer });
    expect(result.mailed).toBe(1);
    expect(mailer).toHaveBeenCalledTimes(2);
  });

  it("never mails a missing-data row", async () => {
    const store = createMemoryStore();
    const { row, page } = ssConfirmedMaterialized();
    const mailer = vi.fn(async () => ({ ok: true }));
    const result = await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => payloadOf(noDataPage(page), { ...row, column: "NO_DATA", signalKey: undefined }),
      mailer,
    });
    expect(result.mailed).toBe(0);
    expect(mailer).not.toHaveBeenCalled();
  });

  it("keeps rows from closed groups on the board", async () => {
    const store = createMemoryStore();
    const { row, page } = ssConfirmedMaterialized();
    const closedRow: WorkbenchRow = { ...row, id: "fut.JD", symbol: "鸡蛋", contract: "JD2701" };
    await store.setBoard({
      origin: "live",
      scannedAt: "2026-12-07 09:55",
      title: "后台扫描",
      cutoffNote: "",
      rows: [closedRow],
      errors: [],
    });
    await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => payloadOf(page, row),
      mailer: async () => ({ ok: true }),
    });
    const board = (await store.getBoard())?.board;
    expect(board?.rows.map((item) => item.id)).toContain("fut.JD");
    expect(board?.rows.map((item) => item.id)).toContain("fut.SS");
  });

  it("leaves the signal unmarked when the mail fails, so the next tick retries", async () => {
    const store = createMemoryStore();
    const { row, page } = ssConfirmedMaterialized();
    const scan = async () => payloadOf(page, row);

    const failed = await runTick({ now: MONDAY_MORNING, store, scan, mailer: async () => ({ ok: false, error: "smtp down" }) });
    expect(failed.mailed).toBe(0);
    expect(failed.errors.join(" ")).toContain("smtp down");
    expect(await store.getSignalKeys([page.live.signal!.key])).toEqual(new Set());

    const mailer = vi.fn(async () => ({ ok: true }));
    const retried = await runTick({ now: MONDAY_MORNING, store, scan, mailer });
    expect(retried.mailed).toBe(1);
  });

  it("does nothing when another tick holds the lock", async () => {
    const store = createMemoryStore();
    await store.acquireLock("tick", 60);
    const scan = vi.fn();
    const result = await runTick({ now: MONDAY_MORNING, store, scan, mailer: vi.fn() });
    expect(result.skipped).toBe("locked");
    expect(scan).not.toHaveBeenCalled();
  });
});

describe("entry notifications", () => {
  const HOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef123456";

  it("sends the first ENTRY detection to WeCom and stamps the first-seen clock", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: false, wecom: true, wecomWebhook: HOOK });
    const { row, page } = ssConfirmedMaterialized();
    const wecom = vi.fn(async () => ({ ok: true }));
    const mailer = vi.fn(async () => ({ ok: true }));
    const scan = async () => payloadOf(page, row);

    const first = await runTick({ now: MONDAY_MORNING, store, scan, mailer, wecomNotifier: wecom });
    expect(first.notified).toBe(1);
    expect(first.mailed).toBe(0);
    expect(wecom).toHaveBeenCalledTimes(1);
    expect(mailer).not.toHaveBeenCalled();
    expect(page.live.signal?.entryFirstAt).toBe("2026-12-07 10:00");
    expect((await store.getBoard())?.board.rows[0].entryFirstAt).toBe("2026-12-07 10:00");

    const second = await runTick({ now: MONDAY_MORNING, store, scan, mailer, wecomNotifier: wecom });
    expect(second.notified).toBe(0);
    expect(wecom).toHaveBeenCalledTimes(1);
  });

  it("never notifies a hard signal that has not entered yet", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: false, wecom: true, wecomWebhook: HOOK });
    const { row, page } = ssConfirmedMaterialized();
    const hardPage: InstrumentPageData = { ...page, live: { ...page.live, column: "HARD_SIGNAL" } };
    const wecom = vi.fn(async () => ({ ok: true }));
    const result = await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => payloadOf(hardPage, { ...row, column: "HARD_SIGNAL" }),
      wecomNotifier: wecom,
    });
    expect(result.notified).toBe(0);
    expect(wecom).not.toHaveBeenCalled();
  });

  it("honours both switches and still records the clock when notifications are off", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: false, wecom: false, wecomWebhook: HOOK });
    const { row, page } = ssConfirmedMaterialized();
    const wecom = vi.fn(async () => ({ ok: true }));
    const mailer = vi.fn(async () => ({ ok: true }));
    const result = await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => payloadOf(page, row),
      mailer,
      wecomNotifier: wecom,
    });
    expect(result.notified).toBe(0);
    expect(result.mailed).toBe(0);
    expect(wecom).not.toHaveBeenCalled();
    expect(mailer).not.toHaveBeenCalled();
    expect(page.live.signal?.entryFirstAt).toBe("2026-12-07 10:00");
  });

  it("labels the email as an entry confirmation", async () => {
    const store = createMemoryStore();
    const { row, page } = ssConfirmedMaterialized();
    const mailer = vi.fn(async (...args: [InstrumentPageData[], Date, string?]) => ({ ok: true, kind: args[2] }));
    await runTick({ now: MONDAY_MORNING, store, scan: async () => payloadOf(page, row), mailer });
    expect(mailer.mock.calls[0][2]).toBe("入场确认");
  });
});

describe("signal journal", () => {
  it("opens a hard signal and closes it with the right outcome", async () => {
    const store = createMemoryStore();
    const { row, page } = ssConfirmedMaterialized();
    const scan = async () => payloadOf(page, row);

    await runTick({ now: MONDAY_MORNING, store, scan, mailer: async () => ({ ok: true }) });
    let journal = await store.getJournal();
    expect(journal.filter((item) => item.status === "active")).toHaveLength(1);
    expect(journal[0].entry).toBe(13795);
    expect(journal[0].score).toBe(row.score);
    expect(row.score).toBeGreaterThan(0);

    const demotedRow = { ...row, column: "WATCH" as const, signalKey: undefined, outcome: "stopped" as const };
    const closedMailer = vi.fn(async () => ({ ok: true }));
    await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => ({ board: { ...payloadOf(page, row).board, rows: [demotedRow] }, pages: new Map() }),
      mailer: async () => ({ ok: true }),
      closedMailer,
    });

    journal = await store.getJournal();
    const closed = journal.filter((item) => item.status === "closed");
    expect(closed).toHaveLength(1);
    expect(closed[0].outcome).toBe("stopped");
    expect(closedMailer).toHaveBeenCalledTimes(1);
  });
});
