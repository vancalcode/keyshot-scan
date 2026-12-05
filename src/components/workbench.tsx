"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { COLUMN_LABEL, COLUMN_ORDER, VENUE_LABEL, columnTone } from "@/lib/format";
import type { BoardSnapshot, ColumnStatus, WorkbenchRow } from "@/lib/types";

const STORAGE_KEY = "keyshotvv-board-v1";

function readStored(): BoardSnapshot | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { v?: number; board?: BoardSnapshot };
    if (parsed.v !== 1 || parsed.board?.origin !== "live" || !Array.isArray(parsed.board.rows)) return null;
    return parsed.board;
  } catch {
    return null;
  }
}

export function Workbench({
  initial,
  weekend,
}: {
  initial: BoardSnapshot;
  weekend: boolean;
}) {
  const [board, setBoard] = useState(initial);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [venue, setVenue] = useState<"all" | "futures" | "okx">("all");
  const [query, setQuery] = useState("");
  const [mobileColumn, setMobileColumn] = useState<ColumnStatus>("HARD_SIGNAL");

  useEffect(() => {
    const stored = readStored();
    if (stored) setBoard(stored);
  }, []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return board.rows.filter((row) => {
      if (venue === "futures" && row.venue === "OKX") return false;
      if (venue === "okx" && row.venue !== "OKX") return false;
      if (!q) return true;
      return `${row.symbol} ${row.contract}`.toLowerCase().includes(q);
    });
  }, [board.rows, query, venue]);

  const counts = useMemo(() => {
    const map = Object.fromEntries(COLUMN_ORDER.map((column) => [column, 0])) as Record<ColumnStatus, number>;
    for (const row of visible) map[row.column] += 1;
    return map;
  }, [visible]);

  async function rescan() {
    setScanning(true);
    setError(null);
    try {
      const response = await fetch("/api/scan", { method: "POST" });
      if (!response.ok) throw new Error("扫描没有完成");
      const next = (await response.json()) as BoardSnapshot;
      if (!Array.isArray(next.rows)) throw new Error("扫描结果不完整");
      setBoard(next);
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, board: next }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "扫描没有完成");
    } finally {
      setScanning(false);
    }
  }

  function restoreSnapshot() {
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
              <span className="text-muted">{board.origin === "live" ? "实时扫描" : "快照"}</span>
              <span className="mx-2 text-line">/</span>
              <time>{board.scannedAt}</time>
              <span className="ml-1 text-muted">上海</span>
            </div>
            <button
              type="button"
              onClick={rescan}
              disabled={scanning}
              className="rounded-full bg-ink px-4 py-1.5 text-sm text-paper disabled:opacity-60"
            >
              {scanning ? "正在扫描…" : "重新扫描"}
            </button>
            {board.origin === "live" ? (
              <button type="button" onClick={restoreSnapshot} className="rounded-full px-3 py-1.5 text-sm text-muted">
                回到 12-05 快照
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-5 py-5">
        {weekend ? (
          <p className="mb-4 text-sm text-muted">周末：国内期货和美股永续按最近交易日理解。XAU、XAG、BTC、ETH 仍可能有行情。</p>
        ) : null}
        {error ? <p className="mb-4 rounded-lg border border-line bg-paper px-3 py-2 text-sm text-up">{error}</p> : null}
        {board.errors.length > 0 ? (
          <p className="mb-4 text-sm text-muted">部分品种没扫完：{board.errors.slice(0, 4).join("；")}</p>
        ) : null}

        <div className="mb-4 flex flex-wrap items-center gap-2">
          {(
            [
              ["all", "全部"],
              ["futures", "国内期货"],
              ["okx", "OKX"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setVenue(id)}
              className={`rounded-full px-3 py-1 text-sm ${venue === id ? "bg-ink text-paper" : "text-muted"}`}
            >
              {label}
            </button>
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
                    .map((row) => <Card key={row.id} row={row} />)
                )}
              </div>
            </section>
          ))}
        </div>

        <footer className="mt-10 border-t border-line pt-5 text-sm leading-6 text-muted">
          <p>硬规则不能关：至少两个较清晰的等高或等低，流动性清扫，信号 K 收盘确认。等点如果在通道里，不用这个假突破模型反做。</p>
          <p className="mt-1">跨周期等点开着（1 小时对 5 分钟，4 小时对 15 分钟只在 OKX，日线对 1 小时）。日线 EMA20 方向过滤保留，默认关闭，这次不判断排列。</p>
          <p className="mt-1">观察池不含沪金、沪银、焦炭、菜粕、纳指、日经，也不编 A 股代码。金银走 OKX 的 XAU、XAG。</p>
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

function Card({ row }: { row: WorkbenchRow }) {
  return (
    <Link
      href={`/instruments/${row.id}?contract=${encodeURIComponent(row.contract)}`}
      className="block rounded-lg border border-line bg-paper px-3 py-3 transition-colors hover:border-ink/25"
    >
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
  );
}
