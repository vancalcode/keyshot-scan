import { COLUMN_ORDER } from "../format";
import type { InstrumentPageData, ScanPayload } from "../market/present";
import { placeholderRow, runScanDetailed } from "../market/present";
import { openGroups, shanghaiToday, tickGroupIds } from "../sessions";
import { MARKET_GROUPS, marketGroupOf } from "../markets";
import { snapshotRow } from "../snapshot";
import { formatShanghai, shanghaiToUtcMs } from "../time";
import type { BoardSnapshot, ColumnStatus, Instrument, Timeframe, WorkbenchRow } from "../types";
import { emptyWatchlistPatch, mergeWatchlist } from "../watchlist-edit";
import { recordEntryRows, stampEntryPage } from "./entry-first";
import { mailMaxPerDay, sendSignalClosedMail, sendSignalMail, type MailResult, type NotifyKind } from "./mail";
import { DEFAULT_NOTIFICATION_SETTINGS, resolveWebhook, type NotificationSettings } from "./settings";
import type { NotifyLogRecord, SignalRecord, TickRecord, TickStore } from "./store";
import { sendSignalWecom, type WecomResult } from "./wecom";

export type Scanner = (ids: string[], universe: Instrument[], deadlineMs: number) => Promise<ScanPayload>;
export type Mailer = (pages: InstrumentPageData[], now: Date, kind?: NotifyKind) => Promise<MailResult>;
export type ClosedMailer = (records: SignalRecord[], now: Date) => Promise<MailResult>;
export type WecomNotifier = (pages: InstrumentPageData[], now: Date, webhook: string, kind?: NotifyKind) => Promise<WecomResult>;

export interface TickInput {
  now: Date;
  store: TickStore;
  /** Injectable for tests; defaults to the real scan. */
  scan?: Scanner;
  mailer?: Mailer;
  closedMailer?: ClosedMailer;
  wecomNotifier?: WecomNotifier;
  groupDeadlineMs?: number;
  /** Stop starting new groups after this, so the function returns before its limit. */
  totalBudgetMs?: number;
}

const BOARD_NOTE = "后台每 5 分钟扫一次开市的组；没开市的组沿用上一次结果。信号只用已收盘 K，同一根信号 K 不重复提醒。";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * Older builds did not tag snapshot fallbacks, so a board written before this
 * change still carries untagged 12-05 rows. Recognise them by content.
 */
function looksLikeSnapshot(row: WorkbenchRow): boolean {
  const snapshot = snapshotRow(row.id);
  return (
    snapshot != null &&
    row.column === snapshot.column &&
    row.summary === snapshot.summary &&
    row.lastLabel === snapshot.lastLabel
  );
}

interface StageResult {
  mailed: number;
  notified: number;
  count: number;
  stale: number;
}

/** Alerts older than this are noise: the entry candle is long gone. */
const MAX_SIGNAL_AGE_MS: Partial<Record<Timeframe, number>> = {
  "1d": 48 * 3_600_000,
  "4H": 12 * 3_600_000,
  "1H": 6 * 3_600_000,
  "60m": 6 * 3_600_000,
  "15m": 3 * 3_600_000,
  "5m": 1 * 3_600_000,
};

function signalAgeMs(signal: InstrumentPageData["live"]["signal"], now: Date): number | null {
  if (!signal?.signalTime) return null;
  const ms = shanghaiToUtcMs(signal.signalTime);
  return Number.isFinite(ms) ? now.getTime() - ms : null;
}

/**
 * One notification stage. Both stages share the dedupe machinery and only
 * differ in the column they watch and the `hard:` / `entry:` key prefix, so a
 * signal can fire once as a hard signal and again once it becomes an entry.
 */
async function notifyStage(
  kind: NotifyKind,
  prefix: string,
  pages: InstrumentPageData[],
  now: Date,
  store: TickStore,
  settings: NotificationSettings,
  webhook: string | null,
  mailer: Mailer,
  wecomNotifier: WecomNotifier,
  errors: string[],
): Promise<StageResult> {
  const notifyKeys = pages.map((page) => `${prefix}${page.live.signal?.key}`);
  let seen = new Set<string>();
  if (notifyKeys.length > 0) {
    seen = await store.getSignalKeys(notifyKeys).catch(() => new Set<string>());
  }
  const fresh = pages.filter((page) => !seen.has(`${prefix}${page.live.signal?.key}`));
  const result: StageResult = { mailed: 0, notified: 0, count: 0, stale: 0 };
  if (fresh.length === 0) return result;

  // A signal that became the board's primary hours after it formed is not a
  // tradable alert any more. Skip it, record it, and never retry.
  const timely: InstrumentPageData[] = [];
  const stale: InstrumentPageData[] = [];
  for (const page of fresh) {
    const age = signalAgeMs(page.live.signal, now);
    const limit = page.live.signal?.eqTf ? MAX_SIGNAL_AGE_MS[page.live.signal.eqTf] : undefined;
    if (age != null && limit != null && age > limit) stale.push(page);
    else timely.push(page);
  }
  const log: NotifyLogRecord[] = [];
  const logOf = (page: InstrumentPageData, action: NotifyLogRecord["action"], error?: string): NotifyLogRecord => ({
    at: formatShanghai(now, false),
    atMs: now.getTime(),
    kind,
    key: page.live.signal?.key ?? "",
    symbol: page.symbol,
    contract: page.contract,
    side: page.live.sideLabel,
    signalTime: page.live.signal?.signalTime,
    entryTime: page.live.signal?.entryTime,
    action,
    error,
  });

  if (stale.length > 0) {
    result.stale = stale.length;
    await store.markSignals(
      [...stale.map((page) => `${prefix}${page.live.signal?.key}`), ...stale.map((page) => page.live.signal?.key ?? "")].filter(Boolean),
      formatShanghai(now, false),
    ).catch(() => {});
    for (const page of stale) {
      log.push(logOf(page, "stale", `信号已过去 ${Math.round((signalAgeMs(page.live.signal, now) ?? 0) / 3_600_000)} 小时，超过时效，未发送`));
    }
  }

  result.count = timely.length;
  const sent: boolean[] = [];
  const timelyKeys = timely.map((page) => page.live.signal?.key ?? "").filter(Boolean);
  let mailError: string | undefined;
  let wecomError: string | undefined;
  if (timely.length > 0 && settings.email) {
    const day = shanghaiToday(now).replace(/-/g, "");
    // The daily cap counts mails actually sent, not attempts: a failed SMTP
    // attempt used to burn the quota and left 124/40 by the evening.
    const count = await store.getMailCount(day).catch(() => 0);
    if (count >= mailMaxPerDay()) {
      mailError = `今天已发 ${count} 封，到了上限（${mailMaxPerDay()}）`;
      errors.push(`${mailError}，这条${kind}没有发`);
    } else {
      const mail = await mailer(timely, now, kind).catch((error) => ({
        ok: false,
        error: errorText(error, "邮件发送失败"),
      }));
      if (mail.ok) {
        result.mailed = timely.length;
        sent.push(true);
        await store.incrMailCount(day).catch(() => {});
      } else {
        mailError = mail.error ?? "未知原因";
        errors.push(`${kind}邮件没发出去：${mailError}`);
      }
    }
  }
  if (timely.length > 0 && settings.wecom) {
    if (!webhook) {
      wecomError = "没有配置 webhook";
      errors.push(`${kind}企业微信没发：没有配置 webhook`);
    } else {
      const push = await wecomNotifier(timely, now, webhook, kind).catch((error) => ({
        ok: false,
        error: errorText(error, "企业微信通知失败"),
      }));
      if (push.ok) {
        result.notified = timely.length;
        sent.push(true);
      } else {
        wecomError = push.error ?? "未知原因";
        errors.push(`${kind}企业微信通知没发出去：${wecomError}`);
      }
    }
  }
  if (timely.length > 0) {
    const failed = mailError || wecomError;
    const delivered = sent.some(Boolean);
    for (const page of timely) log.push(logOf(page, delivered ? "sent" : "failed", delivered ? undefined : failed));
  }
  if (sent.some(Boolean)) {
    // Mark both the staged key and the legacy raw signal key: a rolled contract
    // or a new signal candle still produces a fresh notification.
    await store.markSignals(
      [...timely.map((page) => `${prefix}${page.live.signal?.key}`), ...timelyKeys],
      formatShanghai(now, false),
    ).catch(() => {});
  }
  if (log.length > 0) await store.appendNotifyLog(log).catch(() => {});
  return result;
}

/**
 * One background pass: scan only the groups that are in session, cache every
 * page, merge into the last board, and e-mail hard signals that were not seen
 * before. Every step is idempotent; a duplicate trigger finds the signal keys
 * already marked and sends nothing.
 */
export async function runTick({
  now,
  store,
  scan,
  mailer = sendSignalMail,
  closedMailer = sendSignalClosedMail,
  wecomNotifier = sendSignalWecom,
  groupDeadlineMs = 45_000,
  totalBudgetMs = 240_000,
}: TickInput): Promise<TickRecord> {
  const startedAt = Date.now();
  const base = { at: formatShanghai(now, false), atMs: now.getTime(), store: store.kind };

  let locked = true;
  try {
    locked = await store.acquireLock("tick", 240);
  } catch {
    // A broken lock must not stop the scan; dedupe still guards the e-mail.
    locked = true;
  }
  if (!locked) {
    return {
      ...base,
      groups: [],
      scanned: 0,
      hard: 0,
      newSignals: 0,
      mailed: 0,
      notified: 0,
      closed: 0,
      errors: [],
      partial: false,
      durationMs: Date.now() - startedAt,
      skipped: "locked",
    };
  }

  try {
    const settings = await store.getNotifySettings().catch(() => ({ ...DEFAULT_NOTIFICATION_SETTINGS }));
    const webhook = resolveWebhook(settings);
    const patch = await store.getWatchlist().catch(() => null);
    const universe = mergeWatchlist(patch ?? emptyWatchlistPatch());
    const groups = openGroups(now, universe);
    const errors: string[] = [];
    const pages = new Map<string, InstrumentPageData>();
    let partial = false;
    let scanned = 0;
    const scannedIds = new Set<string>();

    const previous = await store.getBoard().catch(() => null);
    const rowMap = new Map<string, WorkbenchRow>();
    for (const row of previous?.board.rows ?? []) rowMap.set(row.id, row);
    // A cold board (none yet, stale for an hour, or still carrying 12-05
    // snapshot rows) gets one full pass over every group, session or not: the
    // detail page always reads live data, so a frozen snapshot row under
    // HARD_SIGNAL would contradict it forever.
    const previousRows = previous?.board.rows ?? [];
    const hasSnapshotRows = previousRows.some((row) => row.staleSnapshot || looksLikeSnapshot(row));
    const ageMs = previous ? now.getTime() - previous.savedAt : Number.POSITIVE_INFINITY;
    const coldStart = !previous || ageMs > 60 * 60 * 1000 || hasSnapshotRows;
    // 40 min covers the last 60m bar of a session: it is only final after the
    // close, so the first in-session look misses it. Six minutes was too short.
    const previousMoment = new Date(now.getTime() - 40 * 60 * 1000);
    // One tick after a session closes, scan it once more so the final closed
    // bar is included (that is how a stop-out/target lands on the board).
    const justClosed = (["futures", "a_share", "us", "fx"] as const).filter(
      (group) => !groups.includes(group) && tickGroupIds(group, previousMoment, universe).length > 0,
    );
    const scanGroups = coldStart ? MARKET_GROUPS.map((group) => group.id) : [...groups, ...justClosed];
    // Design doc 9.4: re-check hard signals first, then candidates, then the
    // rest of the pool. Use the last board's columns, not the 12-05 snapshot.
    const columns: Record<string, ColumnStatus> = {};
    for (const row of rowMap.values()) columns[row.id] = row.column;

    const scanFn: Scanner =
      scan ?? ((ids, list, deadlineMs) => runScanDetailed(now, ids, list, { deadlineMs, pageBars: undefined, columns }));

    for (const group of scanGroups) {
      if (Date.now() - startedAt > totalBudgetMs) {
        errors.push(`${group} 这轮时间不够，留到下一轮`);
        partial = true;
        break;
      }
      const ids = coldStart
        ? universe.filter((item) => marketGroupOf(item) === group).map((item) => item.id)
        : groups.includes(group)
          ? tickGroupIds(group, now, universe)
          : tickGroupIds(group, previousMoment, universe);
      if (ids.length === 0) continue;
      try {
        const payload = await scanFn(ids, universe, groupDeadlineMs);
        for (const row of payload.board.rows) {
          rowMap.set(row.id, row);
          scannedIds.add(row.id);
        }
        for (const [id, page] of payload.pages) pages.set(id, page);
        scanned += payload.board.rows.length;
        errors.push(...payload.board.errors);
        if (payload.board.errors.some((error) => error.includes("时间不够"))) partial = true;
      } catch (error) {
        errors.push(`${group}：${errorText(error, "扫描失败")}`);
        partial = true;
      }
    }

    const order = new Map(universe.map((item, index) => [item.id, index]));
    const rank = Object.fromEntries(COLUMN_ORDER.map((column, index) => [column, index])) as Record<ColumnStatus, number>;
    // A first tick after a quiet night only scans the open groups; the rest of
    // the board keeps its 12-05 snapshot row instead of vanishing.
    const rows = universe
      .map((item) => {
        const row = rowMap.get(item.id);
        if (row) {
          return row.staleSnapshot || (!scannedIds.has(item.id) && looksLikeSnapshot(row))
            ? { ...row, staleSnapshot: true }
            : row;
        }
        const snapshot = snapshotRow(item.id);
        return snapshot ? { ...snapshot, staleSnapshot: true } : placeholderRow(item);
      })
      .sort(
        (a, b) => rank[a.column] - rank[b.column] || (b.score ?? 0) - (a.score ?? 0) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
      );
    const board: BoardSnapshot = {
      origin: "live",
      scannedAt: formatShanghai(now, false),
      title: "后台扫描",
      cutoffNote: BOARD_NOTE,
      rows,
      errors,
    };

    // The first-recognised-entry clock is independent of notifications: a
    // signal seen on the entry board starts its clock even when every channel
    // is switched off.
    await recordEntryRows(rows, store, now);
    for (const page of pages.values()) await stampEntryPage(page, store);

    // Notification moments, each deduped on its own prefix:
    // - `hard:` the signal candle just closed and the setup landed on the hard
    //   board (next bar not confirmed yet, so no tradable entry);
    // - `entry:` the next close held the signal close, so it is tradable.
    // A signal therefore announces twice at most: once per stage.
    const hardPages = [...pages.values()].filter((page) => page.live.column === "HARD_SIGNAL" && page.live.signal);
    const entryPages = [...pages.values()].filter((page) => page.live.column === "ENTRY" && page.live.signal);

    const hardStage = settings.hardSignal !== false
      ? await notifyStage(
          "硬信号", "hard:", hardPages, now, store, settings, webhook, mailer, wecomNotifier, errors,
        )
      : { mailed: 0, notified: 0, count: 0, stale: 0 };
    const entryStage = await notifyStage(
      "入场确认", "entry:", entryPages, now, store, settings, webhook, mailer, wecomNotifier, errors,
    );

    const mailed = hardStage.mailed + entryStage.mailed;
    const notified = hardStage.notified + entryStage.notified;
    const freshCount = hardStage.count + entryStage.count;
    const entries = entryPages;
    const hardSignals = hardPages;

    // Signal journal: open, refresh, and close hard signals so the outcomes can
    // be reviewed later. A signal that left the hard column this tick is closed
    // with its reason, and the user is e-mailed.
    const atLabel = formatShanghai(now, false);
    const journal = await store.getJournal().catch(() => []);
    const activeMap = new Map(journal.filter((item) => item.status === "active").map((item) => [item.key, item]));
    const currentKeys = new Set<string>();
    const closed: SignalRecord[] = [];

    for (const row of rows) {
      if ((row.column !== "HARD_SIGNAL" && row.column !== "ENTRY") || !row.signalKey) continue;
      const key = row.signalKey;
      currentKeys.add(key);
      const existing = activeMap.get(key);
      if (existing) {
        await store.upsertJournal({
          ...existing,
          lastSeenAtMs: now.getTime(),
          score: row.score ?? existing.score,
          // Keep the last summary that belonged to THIS signal; the board row
          // may already be pointing at a different setup on the same instrument.
          note: row.signalKey === key ? row.summary : existing.note,
        }).catch(() => {});
        continue;
      }
      const page = pages.get(row.id);
      const sig = page?.live.signal;
      if (!sig || sig.key !== key) continue;
      const record: SignalRecord = {
        key,
        id: row.id,
        symbol: row.symbol,
        contract: row.contract,
        side: sig.side,
        layer: row.layer,
        entry: sig.entry,
        stop: sig.stop,
        targets: sig.targets.map((target) => ({ price: target.price, label: target.label })),
        signalTime: sig.signalTime,
        openedAt: atLabel,
        openedAtMs: now.getTime(),
        lastSeenAtMs: now.getTime(),
        score: row.score ?? 0,
        status: "active",
        note: row.summary,
      };
      await store.upsertJournal(record).catch(() => {});
    }

    for (const [key, record] of activeMap) {
      if (currentKeys.has(key)) continue;
      const row = rowMap.get(record.id);
      const closedRecord: SignalRecord = {
        ...record,
        status: "closed",
        outcome: row?.outcome ?? "demoted",
        closedAt: atLabel,
        closedAtMs: now.getTime(),
        note: record.note ?? row?.summary,
      };
      await store.upsertJournal(closedRecord).catch(() => {});
      closed.push(closedRecord);

      // Archive only finished trades: stop taken or all targets realised.
      // A frozen snapshot is written once (hsetnx) and never changed again.
      if (closedRecord.outcome === "stopped" || closedRecord.outcome === "target") {
        await store
          .addArchive({
            key: closedRecord.key,
            id: closedRecord.id,
            symbol: closedRecord.symbol,
            contract: closedRecord.contract,
            side: closedRecord.side,
            layer: closedRecord.layer,
            entry: closedRecord.entry,
            stop: closedRecord.stop,
            targets: closedRecord.targets,
            signalTime: closedRecord.signalTime,
            openedAt: closedRecord.openedAt,
            closedAt: atLabel,
            closedAtMs: now.getTime(),
            outcome: closedRecord.outcome === "stopped" ? "stopped" : "target",
            score: closedRecord.score,
            note: closedRecord.note,
          })
          .catch(() => {});
      }
    }

    if (closed.length > 0 && settings.email) {
      const result = await closedMailer(closed, now).catch((error) => ({ ok: false, error: errorText(error, "邮件发送失败") }));
      if (!result.ok) errors.push(`信号结束邮件没发出去：${result.error ?? "未知原因"}`);
    }

    if (pages.size > 0) await store.putPages(pages).catch(() => {});
    await store.setBoard(board).catch(() => {});

    const record: TickRecord = {
      ...base,
      groups: scanGroups,
      scanned,
      hard: rows.filter((row) => row.column === "HARD_SIGNAL" || row.column === "ENTRY").length,
      hardSignals: hardSignals.length,
      newSignals: freshCount,
      mailed,
      notified,
      stale: hardStage.stale + entryStage.stale,
      entries: entries.length,
      closed: closed.length,
      archived: closed.filter((item) => item.outcome === "stopped" || item.outcome === "target").length,
      errors,
      partial,
      durationMs: Date.now() - startedAt,
    };
    await store.setTick(record).catch(() => {});
    return record;
  } finally {
    await store.releaseLock("tick").catch(() => {});
  }
}
