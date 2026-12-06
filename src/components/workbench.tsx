"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COLUMN_LABEL, COLUMN_ORDER, VENUE_LABEL, columnTone } from "@/lib/format";
import { MARKET_GROUPS, instrumentsInGroup, marketGroupOf, type MarketGroup } from "@/lib/markets";
import {
  FEED_RECHECK_MS,
  REFRESH_MS,
  feedIsStale,
  formatCountdown,
  futuresGroupPlan,
  usSwapCaution,
} from "@/lib/sessions";
import type { BoardSnapshot, ColumnStatus, Instrument, WorkbenchRow } from "@/lib/types";
import {
  addToPatch,
  emptyWatchlistPatch,
  mergeWatchlist,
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
    (a, b) => rank[a.column] - rank[b.column] || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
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
    ...instrumentsInGroup("us", list).map((item) => item.id),
    ...instrumentsInGroup("crypto", list).map((item) => item.id),
    ...instrumentsInGroup("metals", list).map((item) => item.id),
  ];
}

export function Workbench({ initial }: { initial: BoardSnapshot }) {
  const [board, setBoard] = useState(initial);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterId>("all");
  const [query, setQuery] = useState("");
  const [mobileColumn, setMobileColumn] = useState<ColumnStatus>("HARD_SIGNAL");
  const [holdSnapshot, setHoldSnapshot] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<Partial<Record<MarketGroup, number>>>({});
  const [haltedUntil, setHaltedUntil] = useState<Partial<Record<MarketGroup, number>>>({});
  const [now, setNow] = useState(() => Date.now());
  const [patch, setPatch] = useState<WatchlistPatch>(emptyWatchlistPatch);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [restoreArmed, setRestoreArmed] = useState(false);
  const list = useMemo(() => mergeWatchlist(patch), [patch]);
  const inflight = useRef(false);
  const retryAfter = useRef(0);
  const booted = useRef(false);
  const marksRef = useRef(refreshedAt);
  const haltedRef = useRef(haltedUntil);
  const listRef = useRef(list);
  marksRef.current = refreshedAt;
  haltedRef.current = haltedUntil;
  listRef.current = list;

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
          nextRefreshed[group] = stamped;
          const quotes = incoming.rows.filter((row) => rowGroup(row, scanningList) === group && row.quoteAtMs);
          if (group !== "futures" && quotes.length > 0 && quotes.every((row) => feedIsStale(row.quoteAtMs ?? null, stamped))) {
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
    const effective = mergeWatchlist(storedPatch);
    listRef.current = effective;
    const stored = readStored();
    const missing = effective
      .filter((item) => !stored?.board.rows.some((row) => row.id === item.id))
      .map((item) => item.id);
    if (stored && Date.now() - stored.savedAt < REFRESH_MS && missing.length === 0) {
      setBoard({ ...stored.board, rows: alignRows(stored.board.rows, effective, initial.rows) });
      setRefreshedAt(stored.refreshedAt);
      setHaltedUntil(stored.haltedUntil);
      marksRef.current = stored.refreshedAt;
      haltedRef.current = stored.haltedUntil;
      setRefreshing(false);
      booted.current = true;
    } else {
      if (stored) {
        setBoard({ ...stored.board, rows: alignRows(stored.board.rows, effective, initial.rows) });
        setRefreshedAt(stored.refreshedAt ?? {});
        setHaltedUntil(stored.haltedUntil ?? {});
        marksRef.current = stored.refreshedAt ?? {};
        haltedRef.current = stored.haltedUntil ?? {};
      }
      setBoard((previous) => ({ ...previous, rows: alignRows(previous.rows, effective, initial.rows) }));
      const ids = dueIds(Date.now(), marksRef.current, haltedRef.current, listRef.current);
      void refresh(ids).finally(() => {
        booted.current = true;
      });
      if (ids.length === 0) {
        setRefreshing(false);
        booted.current = true;
      }
    }
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
    // Boot once. Later refreshes are driven by the clock effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!booted.current || holdSnapshot || inflight.current || now < retryAfter.current) return;
    const ids = dueIds(now, refreshedAt, haltedUntil, list);
    if (ids.length === 0) return;
    void refresh(ids);
  }, [haltedUntil, holdSnapshot, list, now, refresh, refreshedAt]);

  const minute = Math.floor(now / 60_000);
  const futuresPlan = useMemo(() => futuresGroupPlan(new Date(minute * 60_000), list), [list, minute]);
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
    if ((haltedUntil[group] ?? 0) > now) return "报价暂停";
    if (refreshing && (refreshedAt[group] == null || now - (refreshedAt[group] ?? 0) >= REFRESH_MS - 1000)) {
      return "更新中";
    }
    const last = refreshedAt[group];
    if (!last) return "即将刷新";
    const remain = last + REFRESH_MS - now;
    return remain <= 0 ? "即将刷新" : formatCountdown(remain);
  }

  function commitPatch(next: WatchlistPatch) {
    setPatch(next);
    writeWatchlistPatch(window.localStorage, next);
    listRef.current = mergeWatchlist(next);
  }

  function removeInstrument(id: string) {
    const next = removeFromPatch(patch, id);
    commitPatch(next);
    setBoard((previous) => ({ ...previous, rows: previous.rows.filter((row) => row.id !== id) }));
    setConfirmId(null);
  }

  function restoreDefaults() {
    commitPatch(emptyWatchlistPatch());
    setBoard((previous) => ({ ...previous, rows: alignRows(previous.rows, WATCHLIST, initial.rows) }));
    setRestoreArmed(false);
    setHoldSnapshot(false);
    void refresh(openIds(Date.now(), WATCHLIST));
  }

  function onAdded(instrument: Instrument) {
    const next = addToPatch(patch, instrument);
    commitPatch(next);
    const effective = mergeWatchlist(next);
    setBoard((previous) => ({ ...previous, rows: alignRows(previous.rows, effective, initial.rows) }));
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
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-end justify-between gap-4 px-5 py-5">
          <div>
            <p className="text-[11px] tracking-[0.16em] text-muted">KEYSHOTVV · 等高 / 等低 · 清扫 · 收盘信号 K</p>
            <h1 className="mt-1 text-[1.7rem] font-semibold leading-none">流动性扫描台</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-muted">{board.cutoffNote}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-full border border-line bg-paper px-3 py-1.5 text-sm">
              <span className="text-muted">{refreshing ? "正在更新" : board.origin === "live" && !holdSnapshot ? "实时" : "快照"}</span>
              <span className="mx-2 text-line">/</span>
              <time>{board.scannedAt}</time>
              <span className="ml-1 text-muted">上海</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setHoldSnapshot(false);
                void refresh(openIds(Date.now(), listRef.current));
              }}
              disabled={refreshing}
              className="rounded-full bg-ink px-4 py-1.5 text-sm text-paper disabled:opacity-60"
            >
              {refreshing ? "正在更新…" : "重新扫描"}
            </button>
            <button type="button" onClick={restoreSnapshot} className="rounded-full px-3 py-1.5 text-sm text-muted">
              回到 12-05 快照
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-5 py-5">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setAdding((open) => !open)} className="rounded-full border border-line bg-paper px-3 py-1 text-sm">
            {adding ? "收起" : "添加标的"}
          </button>
          {restoreArmed ? (
            <>
              <span className="text-xs text-muted">恢复后，你加的会去掉，删掉的默认标的会回来。</span>
              <button type="button" onClick={restoreDefaults} className="rounded-full bg-ink px-3 py-1 text-sm text-paper">
                确认恢复
              </button>
              <button type="button" onClick={() => setRestoreArmed(false)} className="rounded-full px-3 py-1 text-sm text-muted">
                取消
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setRestoreArmed(true)} className="rounded-full px-3 py-1 text-sm text-muted">
              恢复默认名单
            </button>
          )}
        </div>
        {adding ? <AddInstrumentForm list={list} onAdded={onAdded} onClose={() => setAdding(false)} /> : null}
        <p className="mb-3 text-xs text-muted">重新扫描和自动刷新都只拉正在交易，或 OKX 仍在报价的品种。已收盘的期货不重复请求。名单存在这台浏览器里。</p>
        {caution ? <p className="mb-3 text-sm text-muted">{caution}</p> : null}
        {error ? <p className="mb-4 rounded-lg border border-line bg-paper px-3 py-2 text-sm text-up">{error}，板上仍是上一次的结果。</p> : null}
        {board.errors.length > 0 ? (
          <p className="mb-4 text-sm text-muted">部分品种没扫完：{board.errors.slice(0, 4).join("；")}</p>
        ) : null}

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <FilterChip active={filter === "all"} onClick={() => setFilter("all")} label="全部" />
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
            className="ml-auto w-full rounded-full border border-line bg-paper px-3 py-1.5 text-sm outline-none placeholder:text-muted sm:w-52"
          />
        </div>

        <div className="mb-3 flex gap-1 overflow-x-auto md:hidden" role="tablist" aria-label="分栏">
          {COLUMN_ORDER.map((column) => (
            <button
              key={column}
              type="button"
              role="tab"
              aria-selected={mobileColumn === column}
              onClick={() => setMobileColumn(column)}
              className={`shrink-0 rounded-full px-3 py-1 text-sm ${mobileColumn === column ? "bg-ink text-paper" : "text-muted"}`}
            >
              {COLUMN_LABEL[column]} {counts[column]}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
          {COLUMN_ORDER.map((column) => (
            <section
              key={column}
              className={`${mobileColumn === column ? "block" : "hidden"} md:block`}
              aria-label={COLUMN_LABEL[column]}
            >
              <header className="mb-2 flex items-baseline justify-between px-1">
                <h2 className={`text-sm font-semibold ${columnTone(column)}`}>{COLUMN_LABEL[column]}</h2>
                <span className="text-xs text-muted">{counts[column]}</span>
              </header>
              <div className="space-y-2">
                {visible.filter((row) => row.column === column).length === 0 ? (
                  <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-muted">这一栏是空的</p>
                ) : (
                  visible
                    .filter((row) => row.column === column)
                    .map((row) => (
                      <Card
                        key={row.id}
                        row={row}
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

        <footer className="mt-10 border-t border-line pt-5 text-sm leading-6 text-muted">
          <p>硬规则不能关：至少两个较清晰的等高或等低，流动性清扫，信号 K 收盘确认。等点如果在通道里，不用这个假突破模型反做。</p>
          <p className="mt-1">跨周期等点开着（1 小时对 5 分钟，4 小时对 15 分钟只在 OKX，日线对 1 小时）。日线 EMA20 方向过滤保留，默认关闭，这次不判断排列。</p>
          <p className="mt-1">观察池不含沪金、沪银、焦炭、菜粕、纳指、日经，也不编 A 股代码。金银走 OKX 的 XAU、XAG，单独一栏。</p>
          <p className="mt-3">
            个人研究工作台，不是交易建议，也不下单。行情来自 OKX 公开接口和新浪期货，可能延迟或缺失。
            <a className="ml-2 underline decoration-line underline-offset-2" href="https://www.tradingview.com/lightweight-charts/">
              K 线组件 Lightweight Charts
            </a>
          </p>
        </footer>
      </main>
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
      className={`rounded-full px-3 py-1 text-sm ${active ? "bg-ink text-paper" : "text-muted"}`}
    >
      {label}
      {meta ? <span className={`ml-2 text-[11px] tabular-nums ${active ? "text-paper/75" : ""}`}>{meta}</span> : null}
    </button>
  );
}

function Card({
  row,
  confirming,
  onAsk,
  onCancel,
  onConfirm,
}: {
  row: WorkbenchRow;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="rounded-lg border border-line bg-paper px-3 py-3">
      <Link href={`/instruments/${row.id}?contract=${encodeURIComponent(row.contract)}`} className="block">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-semibold">{row.symbol}</h3>
          <span className="text-[11px] text-muted">{row.sideLabel}</span>
        </div>
        <p className="mt-0.5 text-[11px] text-muted">
          {row.contract}
          <span className="mx-1">·</span>
          {VENUE_LABEL[row.venue]}
        </p>
        <p className="mt-2 text-[13px] leading-5">{row.summary}</p>
        <p className="mt-2 text-[11px] text-muted">{row.lastLabel}</p>
      </Link>
      {confirming ? (
        <div className="mt-3 border-t border-line pt-2">
          <p className="text-xs leading-5">从扫描台移除{row.symbol}？之后的自动刷新不再扫它。</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={onConfirm} className="rounded-full bg-ink px-3 py-1 text-xs text-paper">
              确认移除
            </button>
            <button type="button" onClick={onCancel} className="rounded-full px-3 py-1 text-xs text-muted">
              取消
            </button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={onAsk} className="mt-2 text-[11px] text-muted">
          移除
        </button>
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
  const [kind, setKind] = useState<"futures" | "okx">("futures");
  const [name, setName] = useState("");
  const [venue, setVenue] = useState("SHFE");
  const [root, setRoot] = useState("");
  const [instId, setInstId] = useState("");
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
        body: JSON.stringify(kind === "futures" ? { kind, name, venue, root } : { kind, name, instId, group: group || null }),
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
      <div className="flex gap-2">
        <button type="button" onClick={() => setKind("futures")} className={`rounded-full px-3 py-1 text-sm ${kind === "futures" ? "bg-ink text-paper" : "text-muted"}`}>
          国内期货
        </button>
        <button type="button" onClick={() => setKind("okx")} className={`rounded-full px-3 py-1 text-sm ${kind === "okx" ? "bg-ink text-paper" : "text-muted"}`}>
          OKX 永续
        </button>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-muted">
          名称
          <input value={name} onChange={(event) => setName(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-sm text-ink" placeholder={kind === "futures" ? "螺纹钢" : "SOL"} />
        </label>
        {kind === "futures" ? (
          <>
            <label className="text-xs text-muted">
              交易所
              <select value={venue} onChange={(event) => setVenue(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-sm text-ink">
                <option value="SHFE">上期所</option>
                <option value="DCE">大商所</option>
                <option value="CZCE">郑商所</option>
                <option value="INE">上期能源</option>
                <option value="GFEX">广期所</option>
              </select>
            </label>
            <label className="text-xs text-muted">
              根码
              <input value={root} onChange={(event) => setRoot(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-sm text-ink" placeholder="RB" />
            </label>
          </>
        ) : (
          <>
            <label className="text-xs text-muted">
              合约
              <input value={instId} onChange={(event) => setInstId(event.target.value)} className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-sm text-ink" placeholder="SOL 或 SOL-USDT-SWAP" />
            </label>
            <label className="text-xs text-muted">
              分组
              <select value={group} onChange={(event) => setGroup(event.target.value as MarketGroup | "")} className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-sm text-ink">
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
        <p className="mt-3 text-xs leading-5 text-muted">没单独记下夜盘的根码，自动刷新只在工作日 09:00–15:00。主力月仍按成交量找，找不到就用连续合约。</p>
      ) : (
        <p className="mt-3 text-xs leading-5 text-muted">BTC、ETH、XAU、XAG 和现有美股会自己归类。其余的要选分组。纳指、日经和 A 股代码不会加入。</p>
      )}
      {error ? <p className="mt-3 text-sm text-up">{error}</p> : null}
      <button type="submit" disabled={pending} className="mt-3 rounded-full bg-ink px-4 py-1.5 text-sm text-paper disabled:opacity-60">
        {pending ? "正在核对…" : "加入并扫描"}
      </button>
    </form>
  );
}
