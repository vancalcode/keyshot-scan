import { describe, expect, it, vi } from "vitest";
import type { InstrumentPageData, ScanPayload } from "../market/present";
import type { WorkbenchRow } from "../types";
import { createMemoryStore } from "./store";
import { runTick } from "./tick";
import { snapshotRow } from "../snapshot";
import { ssConfirmedMaterialized, ssMaterialized } from "./test-fixtures";

// 2026-12-04 23:00 is one hour after the SS fixture signal (12-04 22:00),
// so it is inside the same-session alert window.
const MONDAY_MORNING = new Date("2026-12-04T23:00:00+08:00");

function payloadOf(page: InstrumentPageData, row: WorkbenchRow): ScanPayload {
  return {
    board: {
      origin: "live",
      scannedAt: "2026-12-04 23:00",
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
    expect(page.live.signal?.entryFirstAt).toBe("2026-12-04 23:00");
    expect((await store.getBoard())?.board.rows[0].entryFirstAt).toBe("2026-12-04 23:00");

    const second = await runTick({ now: MONDAY_MORNING, store, scan, mailer, wecomNotifier: wecom });
    expect(second.notified).toBe(0);
    expect(wecom).toHaveBeenCalledTimes(1);
  });

  it("skips a signal that became the primary hours after it formed, and records why", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: true, wecom: true, wecomWebhook: HOOK });
    const { row, page } = ssConfirmedMaterialized();
    // The entry candle is 3.5 days old relative to MONDAY_MORNING: no longer a
    // tradable alert even though it is still the board's primary.
    if (page.live.signal) page.live.signal.signalTime = "2026-12-01 10:00:00";
    const wecom = vi.fn(async () => ({ ok: true }));
    const mailer = vi.fn(async () => ({ ok: true }));
    const scan = async () => payloadOf(page, row);

    const first = await runTick({ now: MONDAY_MORNING, store, scan, mailer, wecomNotifier: wecom });
    expect(first.stale).toBe(1);
    expect(first.notified).toBe(0);
    expect(first.mailed).toBe(0);
    expect(wecom).not.toHaveBeenCalled();
    expect(mailer).not.toHaveBeenCalled();

    const log = await store.getNotifyLog(5);
    expect(log[0]?.action).toBe("stale");
    expect(log[0]?.signalTime).toBe("2026-12-01 10:00:00");

    // Marked as seen: a stale alert is not retried every five minutes.
    const second = await runTick({ now: MONDAY_MORNING, store, scan, mailer, wecomNotifier: wecom });
    expect(second.stale).toBe(0);
    expect(second.notified).toBe(0);
  });

  it("reports a missing webhook instead of silently skipping, then sends once configured", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: false, wecom: true, wecomWebhook: "" });
    const { row, page } = ssConfirmedMaterialized();
    const wecom = vi.fn(async () => ({ ok: true }));
    const scan = async () => payloadOf(page, row);

    const first = await runTick({ now: MONDAY_MORNING, store, scan, mailer: vi.fn(), wecomNotifier: wecom });
    expect(first.notified).toBe(0);
    expect(first.errors.join(" ")).toContain("没有配置 webhook");
    expect(wecom).not.toHaveBeenCalled();

    // The signal is not stamped as notified, so configuring the webhook later
    // still delivers this entry instead of dropping it.
    await store.setNotifySettings({ email: false, wecom: true, wecomWebhook: HOOK });
    const second = await runTick({ now: MONDAY_MORNING, store, scan, mailer: vi.fn(), wecomNotifier: wecom });
    expect(second.notified).toBe(1);
    expect(wecom).toHaveBeenCalledTimes(1);
  });

  it("notifies a hard signal once, then again when it becomes an entry", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: false, wecom: true, wecomWebhook: HOOK });
    const { row, page } = ssConfirmedMaterialized();
    const hardPage: InstrumentPageData = { ...page, live: { ...page.live, column: "HARD_SIGNAL" } };
    const hardRow: WorkbenchRow = { ...row, column: "HARD_SIGNAL" };
    const wecom = vi.fn(async (_pages: InstrumentPageData[], _now: Date, _hook: string, kind?: string) => ({ ok: true, kind }));
    const mailer = vi.fn(async () => ({ ok: true }));

    // Stage 1: still on the hard board, next bar unconfirmed.
    const first = await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => payloadOf(hardPage, hardRow),
      mailer,
      wecomNotifier: wecom,
    });
    expect(first.notified).toBe(1);
    expect(first.hardSignals).toBe(1);
    expect(wecom.mock.calls[0][3]).toBe("硬信号");
    expect(mailer).not.toHaveBeenCalled();
    // No tradable entry yet, so no first-seen clock.
    expect(hardPage.live.signal?.entryFirstAt).toBeUndefined();

    // Repeat tick on the same bar stays quiet.
    const again = await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => payloadOf(hardPage, hardRow),
      mailer,
      wecomNotifier: wecom,
    });
    expect(again.notified).toBe(0);
    expect(wecom).toHaveBeenCalledTimes(1);

    // Stage 2: the next close holds, so the same signal now notifies as entry.
    const second = await runTick({ now: MONDAY_MORNING, store, scan: async () => payloadOf(page, row), mailer, wecomNotifier: wecom });
    expect(second.notified).toBe(1);
    expect(wecom).toHaveBeenCalledTimes(2);
    expect(wecom.mock.calls[1][3]).toBe("入场确认");
    expect(page.live.signal?.entryFirstAt).toBe("2026-12-04 23:00");
  });

  it("keeps the two stages in separate dedupe buckets on one tick", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: true, wecom: false, wecomWebhook: HOOK });
    const { row, page } = ssConfirmedMaterialized();
    const hardPage: InstrumentPageData = { ...page, live: { ...page.live, column: "HARD_SIGNAL" } };
    const hardRow: WorkbenchRow = { ...row, column: "HARD_SIGNAL" };
    // One tick carrying a hard signal and an entry for two different symbols.
    const other: InstrumentPageData = {
      ...page,
      id: "fut.JD",
      contract: "JD2701",
      live: { ...page.live, signal: { ...page.live.signal!, key: "jd-key" } },
    };
    const mailer = vi.fn(async (_pages: InstrumentPageData[], _now: Date, kind?: string) => ({ ok: true, kind }));
    const scan = async () => ({
      board: { ...payloadOf(page, row).board, rows: [hardRow, { ...row, id: "fut.JD", column: "ENTRY" as const }] },
      pages: new Map<string, InstrumentPageData>([
        [hardPage.id, hardPage],
        [other.id, other],
      ]),
    });
    const result = await runTick({ now: MONDAY_MORNING, store, scan, mailer });
    expect(result.mailed).toBe(2);
    expect(mailer.mock.calls.map((call) => call[2]).sort()).toEqual(["入场确认", "硬信号"]);
  });

  it("skips the hard stage when the hard-signal switch is off", async () => {
    const store = createMemoryStore();
    await store.setNotifySettings({ email: true, wecom: false, hardSignal: false, wecomWebhook: HOOK });
    const { row, page } = ssConfirmedMaterialized();
    const hardPage: InstrumentPageData = { ...page, live: { ...page.live, column: "HARD_SIGNAL" } };
    const mailer = vi.fn(async () => ({ ok: true }));

    const hard = await runTick({
      now: MONDAY_MORNING,
      store,
      scan: async () => payloadOf(hardPage, { ...row, column: "HARD_SIGNAL" }),
      mailer,
    });
    expect(hard.mailed).toBe(0);
    expect(mailer).not.toHaveBeenCalled();

    // The entry stage still fires on its own bucket.
    const typed = vi.fn(async (_pages: InstrumentPageData[], _now: Date, kind?: string) => ({ ok: true, kind }));
    const entry = await runTick({ now: MONDAY_MORNING, store, scan: async () => payloadOf(page, row), mailer: typed });
    expect(entry.mailed).toBe(1);
    expect(typed.mock.calls[0][2]).toBe("入场确认");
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
    expect(page.live.signal?.entryFirstAt).toBe("2026-12-04 23:00");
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

describe("stale snapshot rows", () => {
  function watchPayload(page: InstrumentPageData, row: WorkbenchRow): ScanPayload {
    return payloadOf({ ...page, live: { ...page.live, column: "WATCH", signal: null } }, row);
  }

  it("replaces a tagged snapshot row with a live scan on a cold start", async () => {
    const store = createMemoryStore();
    const { row, page } = ssMaterialized();
    await store.setBoard({
      origin: "live",
      scannedAt: "2026-12-05 17:37",
      title: "后台扫描",
      cutoffNote: "",
      rows: [{ ...row, column: "HARD_SIGNAL", staleSnapshot: true, lastLabel: "日线收 13830 · 12-04" }],
      errors: [],
    });
    const liveRow = { ...row, column: "WATCH" as const, staleSnapshot: undefined, signalKey: undefined, outcome: "target" as const };
    const scan = vi.fn(async () => watchPayload(page, liveRow));
    await runTick({ now: MONDAY_MORNING, store, scan, mailer: async () => ({ ok: true }) });
    const board = (await store.getBoard())?.board;
    const ss = board?.rows.find((item) => item.id === "fut.SS");
    expect(ss?.column).toBe("WATCH");
    expect(ss?.staleSnapshot).toBeUndefined();
    expect(scan).toHaveBeenCalled();
  });

  it("recognises an untagged snapshot row from an older build and re-scans it", async () => {
    const store = createMemoryStore();
    const snapshot = snapshotRow("fut.SS");
    if (!snapshot) throw new Error("missing snapshot row");
    await store.setBoard({
      origin: "live",
      scannedAt: "2026-12-08 02:43",
      title: "后台扫描",
      cutoffNote: "",
      rows: [snapshot],
      errors: [],
    });
    const { row, page } = ssMaterialized();
    const liveRow = { ...row, column: "WATCH" as const, signalKey: undefined, outcome: "target" as const };
    const scan = vi.fn(async () => watchPayload(page, liveRow));
    await runTick({ now: MONDAY_MORNING, store, scan, mailer: async () => ({ ok: true }) });
    const ss = (await store.getBoard())?.board.rows.find((item) => item.id === "fut.SS");
    expect(ss?.column).toBe("WATCH");
    expect(ss?.staleSnapshot).toBeUndefined();
    expect(scan).toHaveBeenCalled();
  });
});
