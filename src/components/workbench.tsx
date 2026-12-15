"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SettingsPanel } from "@/components/settings-panel";
import { COLUMN_LABEL, COLUMN_ORDER, VENUE_LABEL, columnTone, splitQuoteLabel } from "@/lib/format";
import { MARKET_GROUPS, instrumentsInGroup, marketGroupOf, type MarketGroup } from "@/lib/markets";
import {
  FEED_RECHECK_MS,
  REFRESH_MS,
  aShareGroupPlan,
  feedIsStale,
  formatCountdown,
  futuresGroupPlan,
  fxGroupPlan,
  usSwapCaution,
} from "@/lib/sessions";
import type { ArchiveRecord } from "@/lib/server/store";
import type { BoardSnapshot, ColumnStatus, Instrument, WorkbenchRow } from "@/lib/types";
import {
  addToPatch,
  emptyWatchlistPatch,
  mergeWatchlist,
  pickPatch,
  readWatchlistPatch,
  removeFromPatch,
  writeWatchlistPatch,
  type WatchlistPatch,
} from "@/lib/watchlist-edit";
import { WATCHLIST } from "@/lib/watchlist";

const STORAGE_KEY = "keyshotvv-board-v2";

type FilterId = "all" | MarketGroup;

interface StoredBoard {
  v: 2;
  savedAt: number;
  board: BoardSnapshot;
  refreshedAt: Partial<Record<MarketGroup, number>>;
  haltedUntil: Partial<Record<MarketGroup, number>>;
}

function rowGroup(row: WorkbenchRow, list: Instrument[]): MarketGroup {
  if (row.marketGroup) return row.marketGroup;
  const instrument = list.find((item) => item.id === row.id);
  return instrument ? marketGroupOf(instrument) : "futures";
}

function readStored(): StoredBoard | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredBoard;
    if (parsed.v !== 2 || parsed.board?.origin !== "live" || !Array.isArray(parsed.board.rows)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function mergeRows(previous: WorkbenchRow[], incoming: WorkbenchRow[], list: Instrument[]): { rows: WorkbenchRow[]; skipped: string[] } {
  const allowed = new Set(list.map((item) => item.id));
  const map = new Map(previous.filter((row) => allowed.has(row.id)).map((row) => [row.id, row]));
  const skipped: string[] = [];
  for (const row of incoming) {
    if (!allowed.has(row.id)) continue;
    const prior = map.get(row.id);
    if (row.error && prior) {
      skipped.push(`${row.symbol}：${row.error}`);
      continue;
    }
    map.set(row.id, row);
  }
  const order = new Map(list.map((item, index) => [item.id, index]));
  const rank = Object.fromEntries(COLUMN_ORDER.map((column, index) => [column, index])) as Record<ColumnStatus, number>;
  const rows = [...map.values()].sort(
    (a, b) => rank[a.column] - rank[b.column] || (b.score ?? 0) - (a.score ?? 0) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
  );
  return { rows, skipped };
}

function dueIds(
  now: number,
  refreshedAt: Partial<Record<MarketGroup, number>>,
  haltedUntil: Partial<Record<MarketGroup, number>>,
  list: Instrument[],
): string[] {
  const ids: string[] = [];
  const moment = new Date(now);
  for (const group of MARKET_GROUPS) {
    if ((haltedUntil[group.id] ?? 0) > now) continue;
    if (group.id === "futures") {
      const plan = futuresGroupPlan(moment, list);
      if (!plan.open) continue;
      if (now - (refreshedAt.futures ?? 0) >= REFRESH_MS) ids.push(...plan.ids);
      continue;
    }
    if (group.id === "a_share") {
      const plan = aShareGroupPlan(moment, list);
      if (!plan.open) continue;
      if (now - (refreshedAt.a_share ?? 0) >= REFRESH_MS) ids.push(...plan.ids);
      continue;
    }
    if (group.id === "fx") {
      const plan = fxGroupPlan(moment, list);
      if (!plan.open) continue;
      if (now - (refreshedAt.fx ?? 0) >= REFRESH_MS) ids.push(...plan.ids);
      continue;
    }
    if (now - (refreshedAt[group.id] ?? 0) >= REFRESH_MS) {
      ids.push(...instrumentsInGroup(group.id, list).map((item) => item.id));
    }
  }
  return ids;
}

function openIds(now: number, list: Instrument[]): string[] {
  const moment = new Date(now);
  return [
    ...futuresGroupPlan(moment, list).ids,
    ...aShareGroupPlan(moment, list).ids,
    ...fxGroupPlan(moment, list).ids,
    ...instrumentsInGroup("us", list).map((item) => item.id),
    ...instrumentsInGroup("crypto", list).map((item) => item.id),
    ...instrumentsInGroup("metals", list).map((item) => item.id),
  ];
}

export interface BackgroundStatus {
  atMs: number;
  stale: boolean;
}

export function Workbench({
  initial,
  bootBoard,
  serverBoardAt,
  background,
}: {
  initial: BoardSnapshot;
  /** Last board the background tick wrote. Shown before any browser scan. */
  bootBoard?: BoardSnapshot;
  /** Epoch ms of that board, used to skip a redundant boot scan. */
  serverBoardAt?: number | null;
  background?: BackgroundStatus | null;
}) {
  const [board, setBoard] = useState<BoardSnapshot>(bootBoard ?? initial);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterId>("all");
  const [query, setQuery] = useState("");
  const [mobileColumn, setMobileColumn] = useState<ColumnStatus>("ENTRY");
  const [archive, setArchive] = useState<ArchiveRecord[]>([]);
  const [holdSnapshot, setHoldSnapshot] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<Partial<Record<MarketGroup, number>>>({});
  const [haltedUntil, setHaltedUntil] = useState<Partial<Record<MarketGroup, number>>>({});
  const [now, setNow] = useState(() => Date.now());
  const [patch, setPatch] = useState<WatchlistPatch>(emptyWatchlistPatch);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [restoreArmed, setRestoreArmed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const list = useMemo(() => mergeWatchlist(patch), [patch]);
  const inflight = useRef(false);
  const retryAfter = useRef(0);
  const booted = useRef(false);
  const marksRef = useRef(refreshedAt);
  const haltedRef = useRef(haltedUntil);
  const listRef = useRef(list);
  const patchRef = useRef(patch);
  const fallbackRows = useMemo(() => bootBoard?.rows ?? initial.rows, [bootBoard, initial.rows]);
  marksRef.current = refreshedAt;
  haltedRef.current = haltedUntil;
  listRef.current = list;
  patchRef.current = patch;

  const persist = useCallback(
    (
      nextBoard: BoardSnapshot,
      nextRefreshed: Partial<Record<MarketGroup, number>>,
      nextHalted: Partial<Record<MarketGroup, number>>,
    ) => {
      const stored: StoredBoard = {
        v: 2,
        savedAt: Date.now(),
        board: nextBoard,
        refreshedAt: nextRefreshed,
        haltedUntil: nextHalted,
      };
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
      } catch {
        // Private mode or a full quota must not break the scan result in memory.
      }
    },
    [],
  );

  const refresh = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0 || inflight.current) return;
      inflight.current = true;
      setRefreshing(true);
      setError(null);
      try {
        const response = await fetch("/api/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids, instruments: listRef.current }),
        });
        if (!response.ok) throw new Error("扫描没有完成");
        const incoming = (await response.json()) as BoardSnapshot;
        if (!Array.isArray(incoming.rows)) throw new Error("扫描结果不完整");
        const scanningList = listRef.current;
        const groups = new Set(ids.map((id) => rowGroup({ id } as WorkbenchRow, scanningList)));
        let nextBoard: BoardSnapshot | null = null;
        setBoard((previous) => {
          const merged = mergeRows(previous.rows, incoming.rows, scanningList);
          nextBoard = {
            ...incoming,
            rows: merged.rows,
            errors: [...incoming.errors, ...merged.skipped],
          };
          return nextBoard;
        });
        const stamped = Date.now();
        const nextRefreshed = { ...marksRef.current };
        const nextHalted = { ...haltedRef.current };
        for (const group of groups) {
          if (group === "futures" && !futuresGroupPlan(new Date(), scanningList).open) continue;
          if (group === "a_share" && !aShareGroupPlan(new Date(), scanningList).open) continue;
          if (group === "fx" && !fxGroupPlan(new Date(), scanningList).open) continue;
          nextRefreshed[group] = stamped;
          const quotes = incoming.rows.filter((row) => rowGroup(row, scanningList) === group && row.quoteAtMs);
          if (
            group !== "futures" &&
            group !== "a_share" &&
            group !== "fx" &&
            quotes.length > 0 &&
            quotes.every((row) => feedIsStale(row.quoteAtMs ?? null, stamped))
          ) {
            nextHalted[group] = stamped + FEED_RECHECK_MS;
          } else {
            delete nextHalted[group];
          }
        }
        marksRef.current = nextRefreshed;
        haltedRef.current = nextHalted;
        setRefreshedAt(nextRefreshed);
        setHaltedUntil(nextHalted);
        if (nextBoard) persist(nextBoard, nextRefreshed, nextHalted);
      } catch (err) {
        retryAfter.current = Date.now() + 30_000;
        setError(err instanceof Error ? err.message : "扫描没有完成");
      } finally {
        inflight.current = false;
        setRefreshing(false);
      }
    },
    [persist],
  );

  useEffect(() => {
    const storedPatch = readWatchlistPatch(window.localStorage);
    setPatch(storedPatch);
    patchRef.current = storedPatch;
    const effective = mergeWatchlist(storedPatch);
    listRef.current = effective;
    const stored = readStored();
    const missing = effective
      .filter((item) => !stored?.board.rows.some((row) => row.id === item.id))
      .map((item) => item.id);
    if (stored && Date.now() - stored.savedAt < REFRESH_MS && missing.length === 0) {
      setBoard({ ...stored.board, rows: alignRows(stored.board.rows, effective, fallbackRows) });
      setRefreshedAt(stored.refreshedAt);
      setHaltedUntil(stored.haltedUntil);
      marksRef.current = stored.refreshedAt;
      haltedRef.current = stored.haltedUntil;
      setRefreshing(false);
      booted.current = true;
    } else {
      if (stored) {
        setBoard({ ...stored.board, rows: alignRows(stored.board.rows, effective, fallbackRows) });
        setRefreshedAt(stored.refreshedAt ?? {});
        setHaltedUntil(stored.haltedUntil ?? {});
        marksRef.current = stored.refreshedAt ?? {};
        haltedRef.current = stored.haltedUntil ?? {};
      }
      setBoard((previous) => ({ ...previous, rows: alignRows(previous.rows, effective, fallbackRows) }));
      // Nothing usable in this tab, so ask the server before paying for a scan:
      // an interactive scan writes its board back, and without a background tick
      // that stored board is the only thing that keeps "Back" fast.
      void bootFromServer(effective, stored?.refreshedAt ?? {}).finally(() => {
        booted.current = true;
      });
    }
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
    // Boot once. Later refreshes are driven by the clock effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Ask for the server's last board. A fresh one is adopted and marked as
   * scanned, so nothing is refetched; an old one is still painted while only
   * the symbols whose group expired are rescanned.
   */
  const bootFromServer = useCallback(
    async (effective: Instrument[], localMarks: Partial<Record<MarketGroup, number>>) => {
      setRefreshing(true);
      let snapshot: { board: BoardSnapshot | null; savedAt: number | null } | null = null;
      try {
        const response = await fetch("/api/board", { cache: "no-store" });
        if (response.ok) snapshot = (await response.json()) as { board: BoardSnapshot | null; savedAt: number | null };
      } catch {
        snapshot = null;
      }
      const serverBoard = snapshot?.board && Array.isArray(snapshot.board.rows) ? snapshot.board : null;
      const serverAt = snapshot?.savedAt ?? serverBoardAt ?? null;
      const sinceServer = serverAt ? Date.now() - serverAt : Number.POSITIVE_INFINITY;

      if (serverBoard && sinceServer < REFRESH_MS) {
        // Fresh enough: adopt it whole and skip the scan entirely.
        setBoard({ ...serverBoard, rows: alignRows(serverBoard.rows, effective, fallbackRows) });
        const marks = Object.fromEntries(MARKET_GROUPS.map((group) => [group.id, serverAt])) as Partial<
          Record<MarketGroup, number>
        >;
        marksRef.current = { ...localMarks, ...marks };
        haltedRef.current = {};
        setRefreshedAt(marksRef.current);
        setHaltedUntil({});
        setRefreshing(false);
        return;
      }

      if (serverBoard && serverBoard.rows.length > 0) {
        // Old but useful: paint it, then rescan only what actually expired.
        setBoard({ ...serverBoard, rows: alignRows(serverBoard.rows, effective, fallbackRows) });
        const serverMarks = Object.fromEntries(MARKET_GROUPS.map((group) => [group.id, serverAt])) as Partial<
          Record<MarketGroup, number>
        >;
        const merged = { ...localMarks, ...serverMarks };
        marksRef.current = merged;
        setRefreshedAt(merged);
        const held = haltedRef.current;
        const ids = dueIds(Date.now(), merged, held, listRef.current);
        if (ids.length === 0) {
          setRefreshing(false);
          return;
        }
        void refresh(ids);
        return;
      }

      // No stored board at all: the tab has to scan.
      const mergedMarks = localMarks;
      marksRef.current = mergedMarks;
      const known = new Set((bootBoard?.rows ?? []).map((row) => row.id));
      const unknown = effective.filter((item) => !known.has(item.id)).map((item) => item.id);
      const ids = unknown.length > 0 ? unknown : dueIds(Date.now(), mergedMarks, haltedRef.current, listRef.current);
      if (ids.length === 0) {
        setRefreshing(false);
        return;
      }
      void refresh(ids);
    },
    [bootBoard, fallbackRows, refresh, serverBoardAt],
  );

  // The background tick only sees the server copy of the list. Adopt it when it
  // is newer than this browser's copy, then fill in any rows the boot board lacks.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/watchlist", { cache: "no-store" });
        if (!response.ok || cancelled) return;
        const payload = (await response.json()) as { patch?: WatchlistPatch };
        if (!payload.patch || cancelled) return;
        const chosen = pickPatch(patchRef.current, payload.patch);
        if (JSON.stringify(chosen) === JSON.stringify(patchRef.current)) return;
        applyPatch(chosen);
        const known = new Set((bootBoard?.rows ?? []).map((row) => row.id));
        const unknown = mergeWatchlist(chosen)
          .filter((item) => !known.has(item.id))
          .map((item) => item.id);
        if (unknown.length > 0) void refresh(unknown);
      } catch {
        // Offline: the local copy keeps the board usable.
      }
    })();
    return () => {
      cancelled = true;
    };
    // Boot once; later edits are pushed from commitPatch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Archive is a frozen review log, not part of the live scan. Load once on
  // mount; it does not change when行情 moves.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/archive", { cache: "no-store" });
        if (!response.ok || cancelled) return;
        const payload = (await response.json()) as { entries?: ArchiveRecord[] };
        if (!cancelled) setArchive(payload.entries ?? []);
      } catch {
        // Archive is optional; the board stays usable without it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!booted.current || holdSnapshot || inflight.current || now < retryAfter.current) return;
    const ids = dueIds(now, refreshedAt, haltedUntil, list);
    if (ids.length === 0) return;
    void refresh(ids);
  }, [haltedUntil, holdSnapshot, list, now, refresh, refreshedAt]);

  // Coming back from a symbol page: the browser may restore this component
  // without remounting it, so the boot effect never runs again. If the tab was
  // hidden long enough for a group to expire, re-check the server board (which
  // an interactive scan in another tab may have refreshed) before scanning.
  useEffect(() => {
    let hiddenAt: number | null = null;
    function onVisibility() {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt == null) return;
      const away = Date.now() - hiddenAt;
      hiddenAt = null;
      // A quick symbol round-trip is covered by the stored board; only a real
      // gap is worth a server round-trip.
      if (away < 60_000) return;
      void bootFromServer(listRef.current, marksRef.current);
    }
    function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted) return;
      void bootFromServer(listRef.current, marksRef.current);
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [bootFromServer]);

  const minute = Math.floor(now / 60_000);
  const futuresPlan = useMemo(() => futuresGroupPlan(new Date(minute * 60_000), list), [list, minute]);
  const fxPlan = useMemo(() => fxGroupPlan(new Date(minute * 60_000), list), [list, minute]);
  const caution = useMemo(() => usSwapCaution(new Date(minute * 60_000)), [minute]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return board.rows.filter((row) => {
      if (filter !== "all" && rowGroup(row, list) !== filter) return false;
      if (!q) return true;
      return `${row.symbol} ${row.contract}`.toLowerCase().includes(q);
    });
  }, [board.rows, filter, list, query]);

  const counts = useMemo(() => {
    const map = Object.fromEntries(COLUMN_ORDER.map((column) => [column, 0])) as Record<ColumnStatus, number>;
    for (const row of visible) map[row.column] += 1;
    return map;
  }, [visible]);

  function chipText(group: MarketGroup): string {
    if (group === "futures" && !futuresPlan.open) {
      return futuresPlan.nextLabel ? `已收盘 · ${futuresPlan.nextLabel}` : "已收盘";
    }
    if (group === "a_share" && !aShareGroupPlan(new Date(), list).open) {
      const next = aShareGroupPlan(new Date(), list).nextLabel;
      return next ? `休市 · ${next}` : "休市";
    }
    if (group === "fx" && !fxPlan.open) {
      return fxPlan.nextLabel ? `休市 · ${fxPlan.nextLabel}` : "休市";
    }
    if ((haltedUntil[group] ?? 0) > now) return "报价暂停";
    if (refreshing && (refreshedAt[group] == null || now - (refreshedAt[group] ?? 0) >= REFRESH_MS - 1000)) {
      return "更新中";
    }
    const last = refreshedAt[group];
    if (!last) return "即将刷新";
    const remain = last + REFRESH_MS - now;
    return remain <= 0 ? "即将刷新" : formatCountdown(remain);
  }

  function applyPatch(next: WatchlistPatch) {
    patchRef.current = next;
    setPatch(next);
    writeWatchlistPatch(window.localStorage, next);
    const effective = mergeWatchlist(next);
    listRef.current = effective;
    setBoard((previous) => ({ ...previous, rows: alignRows(previous.rows, effective, fallbackRows) }));
  }

  async function pushPatch(next: WatchlistPatch) {
    try {
      await fetch("/api/watchlist", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
        keepalive: true,
      });
    } catch {
      // 本机已经存了；下次打开页面会再推一次
    }
  }

  function commitPatch(next: WatchlistPatch) {
    const stamped: WatchlistPatch = { ...next, updatedAt: Date.now() };
    applyPatch(stamped);
    void pushPatch(stamped);
  }

  function removeInstrument(id: string) {
    const next = removeFromPatch(patch, id);
    commitPatch(next);
    setBoard((previous) => ({ ...previous, rows: previous.rows.filter((row) => row.id !== id) }));
    setConfirmId(null);
  }

  function restoreDefaults() {
    commitPatch(emptyWatchlistPatch());
    setBoard((previous) => ({ ...previous, rows: alignRows(previous.rows, WATCHLIST, fallbackRows) }));
    setRestoreArmed(false);
    setHoldSnapshot(false);
    void refresh(openIds(Date.now(), WATCHLIST));
  }

  function onAdded(instrument: Instrument) {
    const next = addToPatch(patch, instrument);
    commitPatch(next);
    const effective = mergeWatchlist(next);
    setBoard((previous) => ({ ...previous, rows: alignRows(previous.rows, effective, fallbackRows) }));
    setAdding(false);
    setHoldSnapshot(false);
    void refresh([instrument.id]);
  }

  function restoreSnapshot() {
    setHoldSnapshot(true);
    sessionStorage.removeItem(STORAGE_KEY);
    setBoard(initial);
    setError(null);
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-bg">
        <div className="mx-auto flex max-w-[1560px] flex-wrap items-end justify-between gap-x-6 gap-y-3 px-5 py-4">
          <div className="min-w-0">
            <h1 className="text-[1.45rem] font-semibold leading-tight tracking-tight">流动性扫描台</h1>
            <p className="mt-1 max-w-[62ch] text-[12.5px] leading-5 text-muted">等高 / 等低 · 清扫 · 收盘信号 K。{board.cutoffNote}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 rounded-lg border border-line bg-paper px-3 py-1.5 text-[13px]">
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  refreshing ? "bg-cand" : board.origin === "live" && !holdSnapshot ? "bg-watch" : "bg-nodata"
                }`}
                aria-hidden
              />
              <span className="font-medium">{refreshing ? "正在更新" : board.origin === "live" && !holdSnapshot ? "实时" : "快照"}</span>
              <time className="num text-muted">{board.scannedAt}</time>
              <span className="text-muted">上海</span>
            </div>
            {background?.stale ? (
              <span
                className="rounded-lg border border-up/25 bg-up/[0.04] px-3 py-1.5 text-[12px] text-up"
                title="后台定时扫描最近一次没有按时回来，检查 Cloudflare Worker 和 /api/cron/tick"
              >
                后台扫描已停 {Math.max(1, Math.round((now - background.atMs) / 60_000))} 分钟
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setHoldSnapshot(false);
                void refresh(openIds(Date.now(), listRef.current));
              }}
              disabled={refreshing}
              className="rounded-lg bg-ink px-4 py-1.5 text-[13px] font-medium text-paper transition-opacity hover:opacity-85 disabled:opacity-50"
            >
              {refreshing ? "正在更新…" : "重新扫描"}
            </button>
            <Link
              href="/journal"
              className="rounded-lg border border-line px-3 py-1.5 text-[13px] text-muted transition-colors hover:bg-paper hover:text-ink"
            >
              信号复盘
            </Link>
            <button
              type="button"
              onClick={restoreSnapshot}
              className="rounded-lg px-3 py-1.5 text-[13px] text-muted transition-colors hover:bg-paper hover:text-ink"
            >
              回到 12-05 快照
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="打开设置"
              className="rounded-lg border border-line px-3 py-1.5 text-[13px] text-muted transition-colors hover:bg-paper hover:text-ink"
            >
              设置
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1560px] px-5 pb-10 pt-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAdding((open) => !open)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-1.5 text-[13px] font-medium transition-colors hover:border-muted/50"
          >
            <span className="text-[15px] leading-none text-muted">{adding ? "−" : "+"}</span>
            {adding ? "收起" : "添加标的"}
          </button>
          {restoreArmed ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-paper py-1 pl-3 pr-1">
              <span className="text-[12px] text-muted">恢复后，你加的会去掉，删掉的默认标的会回来。</span>
              <button type="button" onClick={restoreDefaults} className="rounded-md bg-ink px-2.5 py-1 text-[12px] text-paper">
                确认恢复
              </button>
              <button type="button" onClick={() => setRestoreArmed(false)} className="rounded-md px-2.5 py-1 text-[12px] text-muted hover:text-ink">
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setRestoreArmed(true)}
              className="rounded-lg px-3 py-1.5 text-[13px] text-muted transition-colors hover:bg-paper hover:text-ink"
            >
              恢复默认名单
            </button>
          )}
          <p className="ml-auto hidden text-[12px] text-muted lg:block">只拉正在交易或仍报价的品种，已收盘的期货不重复请求。名单存在这台浏览器里。</p>
        </div>
        {adding ? <AddInstrumentForm list={list} onAdded={onAdded} onClose={() => setAdding(false)} /> : null}
        {caution ? <p className="mb-3 text-[13px] text-muted">{caution}</p> : null}
        {error ? (
          <p className="mb-4 rounded-lg border border-up/25 bg-up/[0.04] px-3 py-2 text-[13px] text-up">{error}，板上仍是上一次的结果。</p>
        ) : null}
        {board.errors.length > 0 ? (
          <details className="mb-3 rounded-lg border border-line bg-paper/60 px-3 py-1.5 text-[12px] text-muted">
            <summary className="cursor-pointer select-none">部分品种没扫完 · {board.errors.length} 条</summary>
            <ul className="mt-1 space-y-0.5 border-t border-line-soft pt-1.5 leading-5">
              {board.errors.slice(0, 10).map((item, index) => (
                <li key={`${index}-${item.slice(0, 12)}`}>{item}</li>
              ))}
              {board.errors.length > 10 ? <li>还有 {board.errors.length - 10} 条…</li> : null}
            </ul>
          </details>
        ) : null}

        <div className="mb-4 flex flex-wrap items-center gap-1.5 border-b border-line pb-3">
          <FilterChip active={filter === "all"} onClick={() => setFilter("all")} label="全部" meta={String(board.rows.length)} />
          {MARKET_GROUPS.map((group) => (
            <FilterChip
              key={group.id}
              active={filter === group.id}
              onClick={() => setFilter(group.id)}
              label={group.label}
              meta={chipText(group.id)}
            />
          ))}
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="找品种或合约"
            aria-label="找品种或合约"
            className="ml-auto w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-[13px] outline-none transition-colors placeholder:text-muted focus:border-muted/60 sm:w-48"
          />
        </div>

        <div className="quiet-scroll mb-3 flex gap-1.5 overflow-x-auto pb-1 lg:hidden" role="tablist" aria-label="分栏">
          {COLUMN_ORDER.map((column) => (
            <button
              key={column}
              type="button"
              role="tab"
              aria-selected={mobileColumn === column}
              onClick={() => setMobileColumn(column)}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] transition-colors ${
                mobileColumn === column ? "border-ink bg-ink text-paper" : "border-line bg-paper text-muted"
              }`}
            >
              <span>{COLUMN_LABEL[column]}</span>
              <span className={`num text-[11px] ${mobileColumn === column ? "text-paper/70" : "text-muted"}`}>{counts[column]}</span>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {COLUMN_ORDER.map((column) => (
            <section
              key={column}
              className={`${mobileColumn === column ? "block" : "hidden"} lg:block`}
              aria-label={COLUMN_LABEL[column]}
            >
              <header className="mb-2 flex items-baseline justify-between gap-2 border-b border-line px-0.5 pb-1.5">
                <h2 className={`flex items-center gap-1.5 text-[13px] font-semibold ${columnTone(column)}`}>
                  {column === "HARD_SIGNAL" && counts[column] > 0 ? (
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-up" aria-hidden />
                  ) : null}
                  {COLUMN_LABEL[column]}
                </h2>
                <span className="num text-[12px] text-muted">{counts[column]}</span>
              </header>
              <div className="space-y-2">
                {visible.filter((row) => row.column === column).length === 0 ? (
                  <p className="rounded-lg border border-dashed border-line/70 px-3 py-5 text-center text-[12px] leading-5 text-muted">
                    {emptyCopy(column)}
                  </p>
                ) : (
                  visible
                    .filter((row) => row.column === column)
                    .map((row) => (
                      <Card
                        key={row.id}
                        row={row}
                        column={column}
                        confirming={confirmId === row.id}
                        onAsk={() => setConfirmId(row.id)}
                        onCancel={() => setConfirmId(null)}
                        onConfirm={() => removeInstrument(row.id)}
                      />
                    ))
                )}
              </div>
            </section>
          ))}
        </div>

        <section className="mt-8 border-t border-line pt-4" aria-label="归档">
          <header className="mb-2 flex items-baseline justify-between gap-2">
            <h2 className="text-[13px] font-semibold text-muted">归档 · 已结束的交易</h2>
            <span className="num text-[12px] text-muted">{archive.length}</span>
          </header>
          {archive.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line/70 px-3 py-4 text-center text-[12px] leading-5 text-muted">
              还没有已全部止盈或全部止损的入场信号
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {archive.map((item) => (
                <article key={item.key} className="rounded-lg border border-line bg-paper px-3 py-2 text-[12px] leading-5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium">{item.symbol} · {item.contract}</span>
                    <span className={item.outcome === "target" ? "text-up" : "text-nodata"}>
                      {item.outcome === "target" ? "全部止盈" : "全部止损"}
                    </span>
                  </div>
                  <div className="num text-muted">
                    {item.side === "long" ? "多" : "空"} · 入场 {item.entry ?? "—"} · 止损 {item.stop ?? "—"}
                  </div>
                  <div className="text-muted">信号 {item.signalTime ?? "—"} · 结束 {item.closedAt}</div>
                </article>
              ))}
            </div>
          )}
        </section>

        <footer className="mt-10 border-t border-line pt-4 text-[12.5px] leading-6 text-muted">
          <p>硬规则不能关：一个清晰的前低/前高（≥2 个触点更优先）、流动性清扫、信号 K 收盘确认、下一根收盘守住信号 K 收盘才算入场；等点在通道里不反做。跨周期等点开着，日线 EMA20 方向过滤默认关闭。</p>
          <p className="mt-1">观察池不含沪金、沪银、焦炭、菜粕、纳指、日经。A 股按代码手动加入，不预置也不编价格；T+1 和涨跌停只做提示，不改规则。个人研究工作台，不是交易建议，不下单。行情来自 OKX 公开接口和新浪期货 / A 股，可能延迟或缺失。</p>
          <p className="mt-2">
            K 线组件{" "}
            <a
              className="underline decoration-line underline-offset-2 hover:text-ink"
              href="https://www.tradingview.com/lightweight-charts/"
            >
              Lightweight Charts
            </a>
          </p>
        </footer>
      </main>
      <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  label,
  meta,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  meta?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors ${
        active ? "bg-ink text-paper" : "text-muted hover:bg-paper hover:text-ink"
      }`}
    >
      {label}
      {meta ? (
        <span className={`num hidden text-[11px] sm:inline ${active ? "text-paper/70" : "text-muted"}`}>{meta}</span>
      ) : null}
    </button>
  );
}

function emptyCopy(column: ColumnStatus): string {
  if (column === "ENTRY") return "还没有信号被确认入场";
  if (column === "HARD_SIGNAL") return "没有同时满足四条硬条件的标的";
  if (column === "CANDIDATE") return "等点已成，还没等到清扫";
  if (column === "NO_STRUCTURE") return "近期没有清晰的双等点";
  if (column === "NO_DATA") return "这次都拉到数据了";
  return "结构没坐实，先放着";
}

function Card({
  row,
  column,
  confirming,
  onAsk,
  onCancel,
  onConfirm,
}: {
  row: WorkbenchRow;
  column: ColumnStatus;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { prefix, price, stamp } = splitQuoteLabel(row.lastLabel);
  const strong = column === "HARD_SIGNAL";
  const medium = column === "CANDIDATE";
  const sideTone = row.side === "long" ? "text-up" : row.side === "short" ? "text-down" : "text-muted";
  return (
    <div
      className={`relative rounded-lg border transition-colors ${
        strong || medium ? "border-line bg-paper" : "border-line/70 bg-paper/50"
      }`}
    >
      {strong ? <span className="absolute inset-y-0 left-0 w-[3px] rounded-l-lg bg-up" aria-hidden /> : null}
      <Link
        href={`/instruments/${row.id}?contract=${encodeURIComponent(row.contract)}`}
        className={`block py-2.5 pr-3 ${strong ? "pl-4" : "pl-3"}`}
      >
        <div className="flex items-baseline justify-between gap-2">
          <h3 className={`truncate font-semibold ${strong ? "text-[15px]" : "text-[14px]"}`}>
            {row.symbol}
            {strong && row.score != null ? (
              <span
                className="ml-1.5 rounded bg-cand/10 px-1 text-[10px] font-normal text-cand"
                title={
                  row.scoreParts
                    ? `层级 ${Math.round(row.scoreParts.layer)} · 等点 ${Math.round(row.scoreParts.eq)} · 清扫 ${Math.round(row.scoreParts.sweep)} · 信号 ${Math.round(row.scoreParts.signal)} · 跨周期 ${Math.round(row.scoreParts.xtf)} · 新鲜 ${Math.round(row.scoreParts.freshness)} · 盈亏比 ${Math.round(row.scoreParts.rr)}`
                    : undefined
                }
              >
                分 {row.score}
              </span>
            ) : null}
          </h3>
          {price ? (
            <span className={`num shrink-0 text-right ${strong ? "text-[15px] font-medium text-up" : "text-[13px]"}`}>
              {prefix ? <span className="mr-1 text-[10px] font-normal text-muted">{prefix}</span> : null}
              {price}
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 flex items-baseline gap-1.5 text-[11px] text-muted">
          <span className="num min-w-0 truncate">{row.contract}</span>
          <span className="shrink-0">{VENUE_LABEL[row.venue]}</span>
          {row.staleSnapshot ? (
            <span
              className="shrink-0 rounded bg-line/60 px-1 text-[10px] text-muted"
              title="这一行还是 12-05 的冻结快照，后台还没扫到它；点开详情看的是刚拉的数据"
            >
              快照
            </span>
          ) : null}
          {row.sideLabel !== "—" ? <span className={`shrink-0 ${sideTone}`}>{row.sideLabel}</span> : null}
          {stamp ? <span className="num ml-auto shrink-0">{stamp}</span> : null}
        </p>
        <p className={`mt-1.5 leading-5 ${strong ? "text-[13px] text-ink" : "text-[12.5px] text-ink/80"}`}>{row.summary}</p>
        {column === "ENTRY" && row.entryFirstAt ? (
          <p className="num mt-1.5 border-t border-line pt-1.5 text-[11px] leading-4 text-muted">
            扫描台检测到入场：{row.entryFirstAt}
          </p>
        ) : null}
        {strong && row.invalidate !== "—" ? (
          <p className="mt-1.5 border-t border-line pt-1.5 text-[11px] leading-4 text-muted">作废：{row.invalidate}</p>
        ) : null}
      </Link>
      {confirming ? (
        <div className="border-t border-line px-3 py-2">
          <p className="text-[12px] leading-5">从扫描台移除{row.symbol}？之后的自动刷新不再扫它。</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={onConfirm} className="rounded-md bg-ink px-2.5 py-1 text-[12px] text-paper">
              确认移除
            </button>
            <button type="button" onClick={onCancel} className="rounded-md px-2.5 py-1 text-[12px] text-muted hover:text-ink">
              取消
            </button>
          </div>
        </div>
      ) : (
        <div className="flex justify-end px-3 pb-1.5">
          <button
            type="button"
            onClick={onAsk}
            className="rounded px-1 text-[11px] text-muted/55 transition-colors hover:text-up"
          >
            移除
          </button>
        </div>
      )}
    </div>
  );
}

function alignRows(current: WorkbenchRow[], list: Instrument[], fallback: WorkbenchRow[]): WorkbenchRow[] {
  return list.map((item) => {
    return (
      current.find((row) => row.id === item.id) ??
      fallback.find((row) => row.id === item.id) ?? {
        id: item.id,
        symbol: item.name,
        contract: item.snapshotContract,
        venue: item.venue,
        column: "WATCH",
        layer: "—",
        sideLabel: "—",
        side: null,
        summary: "刚加入，正在等这次扫描。",
        invalidate: "—",
        nextAction: "等扫描",
        lastLabel: "—",
        tags: ["用户添加"],
        priority: item.priority,
        relatedGroup: item.relatedGroup,
        contractQuality: item.contractQuality,
        marketGroup: marketGroupOf(item),
        biasLabel: "方向过滤关",
        biasNote: "",
        sourceNote: "",
      }
    );
  });
}

function AddInstrumentForm({
  list,
  onAdded,
  onClose,
}: {
  list: Instrument[];
  onAdded: (instrument: Instrument) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<"futures" | "a_share" | "okx" | "yahoo">("futures");
  const [name, setName] = useState("");
  const [venue, setVenue] = useState("SHFE");
  const [root, setRoot] = useState("");
  const [aShareCode, setAShareCode] = useState("");
  const [instId, setInstId] = useState("");
  const [yahooSymbol, setYahooSymbol] = useState("");
  const [group, setGroup] = useState<MarketGroup | "">("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/instruments/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          kind === "futures"
            ? { kind, name, venue, root }
            : kind === "a_share"
              ? { kind, name, code: aShareCode }
              : kind === "yahoo"
                ? { kind, name, symbol: yahooSymbol }
                : { kind, name, instId, group: group || null },
        ),
      });
      const payload = (await response.json()) as { instrument?: Instrument; error?: string };
      if (!response.ok || !payload.instrument) throw new Error(payload.error ?? "没有加入");
      if (list.some((item) => item.id === payload.instrument?.id)) throw new Error("已经在扫描名单里。");
      onAdded(payload.instrument);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "没有加入");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mb-4 rounded-xl border border-line bg-paper p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setKind("futures")}
          className={`rounded-lg border px-3 py-1.5 text-[13px] transition-colors ${
            kind === "futures" ? "border-ink bg-ink text-paper" : "border-line text-muted hover:text-ink"
          }`}
        >
          国内期货
        </button>
        <button
          type="button"
          onClick={() => setKind("okx")}
          className={`rounded-lg border px-3 py-1.5 text-[13px] transition-colors ${
            kind === "okx" ? "border-ink bg-ink text-paper" : "border-line text-muted hover:text-ink"
          }`}
        >
          OKX 永续
        </button>
        <button
          type="button"
          onClick={() => setKind("a_share")}
          className={`rounded-lg border px-3 py-1.5 text-[13px] transition-colors ${
            kind === "a_share" ? "border-ink bg-ink text-paper" : "border-line text-muted hover:text-ink"
          }`}
        >
          A 股
        </button>
        <button
          type="button"
          onClick={() => setKind("yahoo")}
          className={`rounded-lg border px-3 py-1.5 text-[13px] transition-colors ${
            kind === "yahoo" ? "border-ink bg-ink text-paper" : "border-line text-muted hover:text-ink"
          }`}
        >
          外汇/指数/原油
        </button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="text-[12px] text-muted">
          名称
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] text-ink outline-none transition-colors focus:border-muted/60"
            placeholder={kind === "futures" ? "螺纹钢" : kind === "a_share" ? "贵州茅台" : kind === "yahoo" ? "欧元美元" : "SOL"}
          />
        </label>
        {kind === "futures" ? (
          <>
            <label className="text-[12px] text-muted">
              交易所
              <select
                value={venue}
                onChange={(event) => setVenue(event.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] text-ink outline-none transition-colors focus:border-muted/60"
              >
                <option value="SHFE">上期所</option>
                <option value="DCE">大商所</option>
                <option value="CZCE">郑商所</option>
                <option value="INE">上期能源</option>
                <option value="GFEX">广期所</option>
              </select>
            </label>
            <label className="text-[12px] text-muted">
              根码
              <input
                value={root}
                onChange={(event) => setRoot(event.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] text-ink outline-none transition-colors focus:border-muted/60"
                placeholder="RB"
              />
            </label>
          </>
        ) : kind === "a_share" ? (
          <label className="text-[12px] text-muted sm:col-span-2">
            A 股代码
            <input
              value={aShareCode}
              onChange={(event) => setAShareCode(event.target.value)}
              className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] text-ink outline-none transition-colors focus:border-muted/60"
              placeholder="600519 或 sh688981"
            />
          </label>
        ) : kind === "yahoo" ? (
          <label className="text-[12px] text-muted sm:col-span-2">
            Yahoo 代码
            <input
              value={yahooSymbol}
              onChange={(event) => setYahooSymbol(event.target.value)}
              className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] text-ink outline-none transition-colors focus:border-muted/60"
              placeholder="EURUSD=X、NQ=F、^N225 或 CL=F"
            />
          </label>
        ) : (
          <>
            <label className="text-[12px] text-muted">
              合约
              <input
                value={instId}
                onChange={(event) => setInstId(event.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] text-ink outline-none transition-colors focus:border-muted/60"
                placeholder="SOL 或 SOL-USDT-SWAP"
              />
            </label>
            <label className="text-[12px] text-muted">
              分组
              <select
                value={group}
                onChange={(event) => setGroup(event.target.value as MarketGroup | "")}
                className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[13px] text-ink outline-none transition-colors focus:border-muted/60"
              >
                <option value="">看不出来时再选</option>
                <option value="us">美股</option>
                <option value="crypto">加密货币</option>
                <option value="metals">贵金属</option>
              </select>
            </label>
          </>
        )}
      </div>
      {kind === "futures" ? (
        <p className="mt-3 text-[12px] leading-5 text-muted">没单独记下夜盘的根码，自动刷新只在工作日 09:00–15:00。主力月仍按成交量找，找不到就用连续合约。</p>
      ) : kind === "a_share" ? (
        <p className="mt-3 text-[12px] leading-5 text-muted">
          支持沪深和北交所：6 开头上交所、0/3 开头深交所、8/4 开头北交所。创业板 300/301 与科创板 688/689 涨跌停 20%，主板 10%、北交所 30%。只做提示，不改硬规则；T+1 当日不能平。
        </p>
      ) : kind === "yahoo" ? (
        <p className="mt-3 text-[12px] leading-5 text-muted">
          先用 Yahoo 日内 K 线核对，对得上才加入，并跟其他自选一起自动扫描。A 股代码仍请走 A 股入口。指数和原油期货可能延迟，经纪商 CFD 会差几个点。
        </p>
      ) : (
        <p className="mt-3 text-[12px] leading-5 text-muted">BTC、ETH、XAU、XAG 和现有美股会自己归类。其余的要选分组。纳指和日经不会加入。</p>
      )}
      {error ? <p className="mt-3 text-[13px] text-up">{error}</p> : null}
      <button
        type="submit"
        disabled={pending}
        className="mt-3 rounded-lg bg-ink px-4 py-1.5 text-[13px] font-medium text-paper transition-opacity hover:opacity-85 disabled:opacity-50"
      >
        {pending ? "正在核对…" : "加入并扫描"}
      </button>
    </form>
  );
}
