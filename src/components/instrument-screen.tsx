"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChartDesk } from "@/components/chart-desk";
import { COLUMN_LABEL, columnTone } from "@/lib/format";
import { marketGroupOf } from "@/lib/markets";
import type { InstrumentPageData } from "@/lib/market/present";
import {
  FEED_RECHECK_MS,
  REFRESH_MS,
  feedIsStale,
  formatCountdown,
  formatSessionWhen,
  futuresInSession,
  instrumentRefreshable,
  nextFuturesOpen,
  usSwapCaution,
} from "@/lib/sessions";
import { mergeWatchlist, readWatchlistPatch } from "@/lib/watchlist-edit";
import { findInstrument } from "@/lib/watchlist";

export function InstrumentScreen({ initial }: { initial: InstrumentPageData }) {
  const [data, setData] = useState(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const refreshedAt = useRef(Date.now());
  const inflight = useRef(false);
  const instrument = findInstrument(initial.id);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const moment = new Date(now);
  const group = instrument ? marketGroupOf(instrument) : "futures";
  const polling = instrument ? instrumentRefreshable(instrument, moment, data.live.quoteAtMs ?? null) : false;
  const stale = data.live.quoteAtMs != null && feedIsStale(data.live.quoteAtMs, now);
  const wait = stale ? FEED_RECHECK_MS : REFRESH_MS;
  const remain = refreshedAt.current + wait - now;
  const closed = group === "futures" && instrument ? !futuresInSession(instrument.root, moment) : false;
  const nextOpen = closed && instrument ? nextFuturesOpen(instrument.root, moment) : null;

  useEffect(() => {
    if (closed || inflight.current) return;
    if (!polling && !stale) return;
    if (remain > 0) return;
    void reload();
    // remain hits zero once per interval; reload resets the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closed, now, polling, stale]);

  async function reload() {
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
            body: JSON.stringify({ instrument: custom, contract: data.contract }),
          })
        : await fetch(`/api/instrument?id=${encodeURIComponent(data.id)}&contract=${encodeURIComponent(data.contract)}`);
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
  const caution = group === "us" ? usSwapCaution(moment) : null;

  return (
    <div className="min-h-screen">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-end justify-between gap-3 px-5 py-4">
          <div>
            <Link href="/" className="text-xs text-muted">
              返回扫描台
            </Link>
            <h1 className="mt-1 text-2xl font-semibold">
              {data.symbol}
              <span className="ml-2 text-base font-normal text-muted">{data.contract}</span>
            </h1>
            <p className="mt-1 text-sm text-muted">
              {data.venueLabel}
              {data.priorityNote ? ` · ${data.priorityNote}` : ""}
            </p>
          </div>
          <div className="text-right">
            <p className="text-sm">最新 {data.live.lastLabel}</p>
            <p className="mt-1 text-xs tabular-nums text-muted">{clock}</p>
            {caution ? <p className="mt-1 max-w-xs text-xs text-muted">{caution}</p> : null}
          </div>
        </div>
      </header>
      <main className="mx-auto grid max-w-[1440px] gap-6 px-5 py-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        {error ? <p className="text-sm text-up lg:col-span-2">{error}，图上仍是上一次的行情。</p> : null}
        <ChartDesk
          candles={data.candles}
          levels={data.levels}
          initialTf={data.initialTf}
          timeframes={data.timeframes}
          fetchedAt={data.fetchedAt}
          sourceNote={data.live.sourceNote}
        />
        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <section className="rounded-xl border border-line bg-paper p-4">
            <p className="text-xs text-muted">12-05 快照</p>
            <h2 className={`mt-1 text-lg font-semibold ${columnTone(data.snapshot.column)}`}>
              {COLUMN_LABEL[data.snapshot.column]}
              <span className="ml-2 text-sm font-normal text-ink">{data.snapshot.sideLabel}</span>
            </h2>
            <p className="mt-2 text-sm leading-6">{data.snapshot.summary}</p>
            <p className="mt-2 text-xs text-muted">{data.snapshot.layer}</p>
          </section>
          <section className="rounded-xl border border-line bg-paper p-4">
            <p className="text-xs text-muted">当前 K 线复算 · {data.fetchedAt}</p>
            <h2 className={`mt-1 text-lg font-semibold ${columnTone(data.live.column)}`}>
              {data.live.columnLabel}
              <span className="ml-2 text-sm font-normal text-ink">{data.live.sideLabel}</span>
            </h2>
            <p className="mt-2 text-sm leading-6">{data.live.summary}</p>
            <p className="mt-2 text-xs text-muted">{data.live.agree ? "和快照同一栏。" : "和快照不是同一栏。图上画的是这次 K 线算出来的位置。"}</p>
            {data.live.warnings.length > 0 ? <p className="mt-2 text-xs text-nodata">{data.live.warnings.join("，")}</p> : null}
          </section>
          <dl className="space-y-3 rounded-xl border border-line bg-paper p-4 text-sm">
            <div>
              <dt className="text-xs text-muted">作废</dt>
              <dd className="mt-1 leading-6">{data.live.column === "HARD_SIGNAL" ? data.live.invalidate : data.snapshot.invalidate}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">下次</dt>
              <dd className="mt-1 leading-6">{data.live.nextAction}</dd>
            </div>
            {data.levels ? (
              <div>
                <dt className="text-xs text-muted">图上的位置</dt>
                <dd className="mt-1 space-y-1 leading-6">
                  {data.levels.lines.map((line) => (
                    <div key={`${line.kind}-${line.price}`}>{line.title}</div>
                  ))}
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="text-xs text-muted">方向</dt>
              <dd className="mt-1 leading-6">{data.live.biasNote}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">合约</dt>
              <dd className="mt-1">{data.contract}</dd>
            </div>
          </dl>
          <p className="px-1 text-xs leading-5 text-muted">{data.habitNote}</p>
          <p className="px-1 text-xs leading-5 text-muted">个人研究记录，不是下单指令。价格以你的交易终端为准。</p>
        </aside>
      </main>
    </div>
  );
}
