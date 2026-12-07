"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChartDesk } from "@/components/chart-desk";
import { COLUMN_LABEL, columnTone, splitQuoteLabel, tfLabel } from "@/lib/format";
import { marketGroupOf } from "@/lib/markets";
import type { InstrumentPageData } from "@/lib/market/present";
import type { ColumnStatus } from "@/lib/types";
import {
  FEED_RECHECK_MS,
  REFRESH_MS,
  aShareCaution,
  aShareInSession,
  feedIsStale,
  formatCountdown,
  formatSessionWhen,
  futuresInSession,
  instrumentRefreshable,
  nextAShareOpen,
  nextFuturesOpen,
  usSwapCaution,
} from "@/lib/sessions";
import { mergeWatchlist, readWatchlistPatch } from "@/lib/watchlist-edit";
import { findInstrument } from "@/lib/watchlist";

/** One plain sentence that turns the column into an instruction. */
function columnHeadline(column: ColumnStatus, sideLabel: string): string {
  if (column === "HARD_SIGNAL") return `已触发（${sideLabel}）· 等下一根收盘守住信号 K 收盘就入场`;
  if (column === "ENTRY") return `已入场（${sideLabel}）· 入场/止损/目标已经给好，止损不随小周期入场点移动`;
  if (column === "CANDIDATE") return "还在准备 · 等清扫和收盘信号 K，未收盘不算";
  if (column === "WATCH") return "先观望 · 结构还没坐实，或落在通道里不反做";
  if (column === "NO_STRUCTURE") return "暂无格局 · 近端没有清晰的双等点";
  return "缺数据 · 行情没拉到，不编价格";
}

export function InstrumentScreen({ initial }: { initial: InstrumentPageData }) {
  const [data, setData] = useState(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const refreshedAt = useRef(Date.now());
  const inflight = useRef(false);
  const staleBoot = useRef(Boolean(initial.stale));
  const instrument = findInstrument(initial.id);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // The server may have answered from its page cache. Paint that immediately,
  // then refresh once in the background instead of making the user wait.
  useEffect(() => {
    if (!staleBoot.current) return;
    staleBoot.current = false;
    void reload(true);
    // Runs once for the initial payload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const moment = new Date(now);
  const group = initial.marketGroup ?? (instrument ? marketGroupOf(instrument) : "futures");
  const polling = instrument ? instrumentRefreshable(instrument, moment, data.live.quoteAtMs ?? null) : false;
  const stale = data.live.quoteAtMs != null && feedIsStale(data.live.quoteAtMs, now);
  const wait = stale ? FEED_RECHECK_MS : REFRESH_MS;
  const remain = refreshedAt.current + wait - now;
  const closed =
    group === "futures" && instrument
      ? !futuresInSession(instrument.root, moment)
      : group === "a_share"
        ? !aShareInSession(moment)
        : false;
  const nextOpen =
    group === "futures" && instrument
      ? nextFuturesOpen(instrument.root, moment)
      : group === "a_share" && closed
        ? nextAShareOpen(moment)
        : null;

  useEffect(() => {
    if (closed || inflight.current) return;
    if (!polling && !stale) return;
    if (remain > 0) return;
    void reload();
    // remain hits zero once per interval; reload resets the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closed, now, polling, stale]);

  async function reload(force = false) {
    if (inflight.current) return;
    inflight.current = true;
    refreshedAt.current = Date.now();
    setRefreshing(true);
    setError(null);
    try {
      const known = findInstrument(data.id);
      const custom = known ? null : mergeWatchlist(readWatchlistPatch(window.localStorage)).find((item) => item.id === data.id);
      const response = custom
        ? await fetch("/api/instrument", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ instrument: custom, contract: data.contract, refresh: force }),
          })
        : await fetch(
            `/api/instrument?id=${encodeURIComponent(data.id)}&contract=${encodeURIComponent(data.contract)}${force ? "&refresh=1" : ""}`,
          );
      if (!response.ok) throw new Error("行情没有更新");
      const next = (await response.json()) as InstrumentPageData;
      if (!next?.live?.lastLabel) throw new Error("行情没有更新");
      setData(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "行情没有更新");
    } finally {
      inflight.current = false;
      setRefreshing(false);
    }
  }

  const clock = closed
    ? `已收盘${nextOpen ? ` · ${formatSessionWhen(nextOpen, moment)}` : ""}`
    : refreshing
      ? "正在更新"
      : stale
        ? "报价暂停"
        : formatCountdown(remain);
  const caution =
    group === "us" ? usSwapCaution(moment) : group === "a_share" ? aShareCaution(initial.board ?? "主板", moment) : null;

  const { prefix: lastPrefix, price: lastPrice, stamp: lastStamp } = splitQuoteLabel(data.live.lastLabel);

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-bg">
        <div className="mx-auto flex max-w-[1560px] flex-wrap items-end justify-between gap-x-6 gap-y-3 px-5 py-4">
          <div className="min-w-0">
            <Link href="/" className="inline-flex items-center gap-1 text-[12px] text-muted transition-colors hover:text-ink">
              ← 返回扫描台
            </Link>
            <h1 className="mt-1.5 flex items-baseline gap-2.5">
              <span className="truncate text-[1.4rem] font-semibold leading-tight">{data.symbol}</span>
              <span className="num text-[14px] font-normal text-muted">{data.contract}</span>
            </h1>
            <p className="mt-0.5 text-[12px] text-muted">
              {data.venueLabel}
              {data.priorityNote ? ` · ${data.priorityNote}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-end gap-5">
            <div className="text-right">
              <p className="num whitespace-nowrap text-[1.35rem] font-medium leading-none">
                {lastPrefix ? <span className="mr-1 text-[12px] font-normal text-muted">{lastPrefix}</span> : null}
                {lastPrice || "—"}
              </p>
              <p className="num mt-1 whitespace-nowrap text-[11px] text-muted">{lastStamp}</p>
            </div>
            <div className="shrink-0 text-right text-[12px] text-muted">
              <p className="num whitespace-nowrap">{clock}</p>
              {caution ? <p className="mt-1 max-w-[220px] text-[11px] leading-4">{caution}</p> : null}
            </div>
          </div>
        </div>
      </header>
      <main className="mx-auto grid max-w-[1560px] gap-5 px-5 pb-10 pt-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        {error ? (
          <p className="rounded-lg border border-up/25 bg-up/[0.04] px-3 py-2 text-[13px] text-up lg:col-span-2">
            {error}，图上仍是上一次的行情。
          </p>
        ) : null}
        <ChartDesk
          candles={data.candles}
          levels={data.levels}
          initialTf={data.initialTf}
          timeframes={data.timeframes}
          fetchedAt={data.fetchedAt}
          sourceNote={data.live.sourceNote}
        />
        <aside className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          <section className="rounded-xl border border-line bg-paper">
            <div className="flex items-center justify-between border-b border-line px-3.5 py-2.5">
              <h2 className="text-[12px] font-medium text-muted">分栏判定</h2>
              <span
                className={`rounded-md px-1.5 py-0.5 text-[11px] ${
                  data.live.agree ? "bg-down/10 text-down" : "bg-cand/10 text-cand"
                }`}
              >
                {data.live.agree ? "一致" : "不一致"}
              </span>
            </div>
            <div className="divide-y divide-line-soft">
              <div className="px-3.5 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-muted">12-05 快照</span>
                  <span className={`text-[13px] font-semibold ${columnTone(data.snapshot.column)}`}>
                    {COLUMN_LABEL[data.snapshot.column]}
                    <span className="ml-1.5 text-[12px] font-normal text-ink">{data.snapshot.sideLabel}</span>
                  </span>
                </div>
                <p className="mt-1 text-[12px] leading-5 text-ink/80">{data.snapshot.summary}</p>
                <p className="mt-0.5 text-[11px] text-muted">{data.snapshot.layer}</p>
              </div>
              <div className="px-3.5 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-muted">当前复算 · {data.fetchedAt}</span>
                  <span className={`text-[13px] font-semibold ${columnTone(data.live.column)}`}>
                    {data.live.columnLabel}
                    <span className="ml-1.5 text-[12px] font-normal text-ink">{data.live.sideLabel}</span>
                  </span>
                </div>
                <p className="mt-1 text-[12px] leading-5 text-ink/80">{data.live.summary}</p>
                <p className="mt-0.5 text-[11px] text-muted">{data.live.layer}</p>
                <p className="mt-1.5 text-[12px] font-medium leading-5 text-ink">{columnHeadline(data.live.column, data.live.sideLabel)}</p>
              </div>
            </div>
            <p className="border-t border-line px-3.5 py-2 text-[11px] leading-4 text-muted">
              {data.live.agree ? "和快照同一栏。" : "和快照不是同一栏。图上画的是这次 K 线算出来的位置。"}
            </p>
            {data.live.warnings.length > 0 ? (
              <p className="px-3.5 pb-2 text-[11px] text-nodata">{data.live.warnings.join("，")}</p>
            ) : null}
          </section>

          <dl className="divide-y divide-line rounded-xl border border-line bg-paper text-[13px]">
            <div className="px-3.5 py-2.5">
              <dt className="text-[11px] text-muted">下一步</dt>
              <dd className="mt-0.5 leading-5">{data.live.nextAction}</dd>
            </div>
            <div className="px-3.5 py-2.5">
              <dt className="text-[11px] text-muted">作废条件</dt>
              <dd className="mt-0.5 leading-5">
                {data.live.column === "HARD_SIGNAL" || data.live.column === "ENTRY" ? data.live.invalidate : data.snapshot.invalidate}
              </dd>
            </div>
            {data.live.column === "ENTRY" && data.live.signal?.entryFirstAt ? (
              <div className="px-3.5 py-2.5">
                <dt className="text-[11px] text-muted">首次识别入场</dt>
                <dd className="num mt-0.5 leading-5">
                  {data.live.signal.entryFirstAt} <span className="text-[11px] text-muted">上海 · 扫描台识别时间，不是信号 K 时间</span>
                </dd>
              </div>
            ) : null}
            {data.levels ? (
              <div className="px-3.5 py-2.5">
                <dt className="text-[11px] text-muted">
                  图上要盯的位置{data.levels?.sourceTf ? `（${tfLabel(data.levels.sourceTf)}）` : ""}
                </dt>
                <dd className="mt-1 space-y-0.5">
                  {data.levels.lines.map((line) => (
                    <div key={`${line.kind}-${line.price}`} className="num text-[12.5px] leading-5">
                      {line.title}
                    </div>
                  ))}
                </dd>
              </div>
            ) : null}
            <div className="px-3.5 py-2.5">
              <dt className="text-[11px] text-muted">方向参考</dt>
              <dd className="mt-0.5 text-[12.5px] leading-5">{data.live.biasNote}</dd>
            </div>
          </dl>
          <p className="px-1 text-[11px] leading-5 text-muted">{data.habitNote}</p>
          <p className="px-1 text-[11px] leading-5 text-muted">个人研究记录，不是下单指令。价格以你的交易终端为准。</p>
        </aside>
      </main>
    </div>
  );
}
