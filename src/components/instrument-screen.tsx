"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChartDesk } from "@/components/chart-desk";
import { columnTone, splitQuoteLabel, tfLabel, trimPrice } from "@/lib/format";
import { marketGroupOf } from "@/lib/markets";
import type { InstrumentPageData } from "@/lib/market/present";
import type { SignalHistoryItem } from "@/lib/server/signal-history";
import type { ColumnStatus, SignalOutcome } from "@/lib/types";
import {
  FEED_RECHECK_MS,
  REFRESH_MS,
  aShareCaution,
  aShareInSession,
  feedIsStale,
  formatCountdown,
  formatSessionWhen,
  futuresInSession,
  fxCaution,
  fxInSession,
  instrumentRefreshable,
  nextAShareOpen,
  nextFuturesOpen,
  nextFxOpen,
  usSwapCaution,
} from "@/lib/sessions";
import { mergeWatchlist, readWatchlistPatch } from "@/lib/watchlist-edit";
import { findInstrument } from "@/lib/watchlist";

/** One plain sentence that turns the column into an instruction. */
function columnHeadline(column: ColumnStatus, sideLabel: string): string {
  if (column === "HARD_SIGNAL") return `信号已成立（${sideLabel}）· 等下一根收盘守住信号 K 收盘才算入场`;
  if (column === "ENTRY") return `可入场（${sideLabel}）· 价位已给好，止损固定在信号 K 影线`;
  if (column === "CANDIDATE") return "还在准备 · 等清扫和收盘信号 K，未收盘不算";
  if (column === "WATCH") return "先观望 · 结构还没坐实";
  if (column === "NO_STRUCTURE") return "近端没有清晰的双等点";
  return "这次没拉到行情，不编价格";
}

const OUTCOME_LABEL: Record<SignalOutcome, string> = {
  stopped: "打到止损",
  target: "目标达成",
  invalidated: "结构作废",
  broken: "真破位",
  demoted: "降级回观察",
};

function historyOutcomeLabel(item: SignalHistoryItem): string {
  if (item.status === "active") return "进行中";
  return item.outcome ? OUTCOME_LABEL[item.outcome] : "已结束";
}

/**
 * Entry/hard-signal numbers with the timeframe that owns each one spelled out.
 * The signal K and its markers live on `sourceTf`; a refined fill lives on the
 * smaller `entryTf`, so its entry marker is drawn on that smaller chart.
 */
function TradePlan({
  signal,
  sourceTf,
}: {
  signal: NonNullable<InstrumentPageData["live"]["signal"]>;
  sourceTf?: import("@/lib/types").Timeframe;
}) {
  const signalTf = tfLabel(sourceTf ?? signal.eqTf);
  const fillTf = signal.entryTf ? tfLabel(signal.entryTf) : null;
  return (
    <section className="rounded-xl border border-line bg-paper">
      <h2 className="border-b border-line px-3.5 py-2.5 text-[12px] font-medium text-muted">交易参数</h2>
      <dl className="divide-y divide-line-soft text-[13px]">
        {signal.entryFirstAt ? (
          <div className="px-3.5 py-2.5">
            <dt className="text-[11px] text-muted">扫描台检测到入场 · 上海时间</dt>
            <dd className="num mt-0.5 text-[15px] font-medium text-ink">{signal.entryFirstAt}</dd>
            <dd className="mt-0.5 text-[11px] leading-4 text-muted">这是我们识别到入场的时间，不是信号 K 的收盘时间</dd>
          </div>
        ) : null}
        <div className="px-3.5 py-2.5">
          <dt className="text-[11px] text-muted">信号 K · {signalTf}</dt>
          <dd className="num mt-0.5 leading-5">{signal.signalTime ?? "—"} 收盘</dd>
          <dd className="mt-0.5 text-[11px] leading-4 text-muted">清扫与信号箭头画在这根周期的图上</dd>
        </div>
        {signal.entry != null ? (
          <div className="px-3.5 py-2.5">
            <dt className="text-[11px] text-muted">入场价</dt>
            <dd className="num mt-0.5 text-[15px] font-medium text-ink">{trimPrice(signal.entry)}</dd>
            <dd className="mt-0.5 text-[11px] leading-4 text-muted">
              {signal.entryKind && fillTf ? `从 ${fillTf} 小周期找更好的成交点，入场标记画在 ${fillTf} 图上` : "取确认 K 的收盘价"}
            </dd>
          </div>
        ) : null}
        {signal.stop != null ? (
          <div className="px-3.5 py-2.5">
            <dt className="text-[11px] text-muted">止损 · 固定在信号 K 影线</dt>
            <dd className="num mt-0.5 text-[15px] font-medium text-down">{trimPrice(signal.stop)}</dd>
            <dd className="mt-0.5 text-[11px] leading-4 text-muted">不随小周期入场点移动</dd>
          </div>
        ) : null}
        {signal.targets.length > 0 ? (
          <div className="px-3.5 py-2.5">
            <dt className="text-[11px] text-muted">目标</dt>
            <dd className="num mt-1 space-y-0.5 text-[13px] leading-5">
              {signal.targets.map((target) => (
                <div key={`${target.price}-${target.label}`}>
                  {trimPrice(target.price)} <span className="text-[11px] text-muted">{target.label}</span>
                </div>
              ))}
            </dd>
          </div>
        ) : null}
        {signal.invalidate ? (
          <div className="px-3.5 py-2.5">
            <dt className="text-[11px] text-muted">作废条件</dt>
            <dd className="mt-0.5 text-[12.5px] leading-5">{signal.invalidate}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

export function InstrumentScreen({
  initial,
  history = [],
}: {
  initial: InstrumentPageData;
  history?: SignalHistoryItem[];
}) {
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
        : group === "fx"
          ? !fxInSession(moment)
          : false;
  const nextOpen =
    group === "futures" && instrument
      ? nextFuturesOpen(instrument.root, moment)
      : group === "a_share" && closed
        ? nextAShareOpen(moment)
        : group === "fx" && closed
          ? nextFxOpen(moment)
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
    group === "us" ? usSwapCaution(moment) : group === "a_share" ? aShareCaution(initial.board ?? "主板", moment) : group === "fx" ? fxCaution(moment) : null;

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
          {/* 当前判定：一句话结论 + 这是什么时候算出来的 */}
          <section className="rounded-xl border border-line bg-paper px-3.5 py-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[12px] font-medium text-muted">当前判定 · {data.fetchedAt} 复算</h2>
              <span className={`text-[15px] font-semibold ${columnTone(data.live.column)}`}>
                {data.live.columnLabel}
                {data.live.sideLabel !== "—" ? (
                  <span className="ml-1 text-[13px] font-normal text-ink">{data.live.sideLabel}</span>
                ) : null}
              </span>
            </div>
            <p className="mt-2 text-[13px] font-medium leading-5 text-ink">
              {columnHeadline(data.live.column, data.live.sideLabel)}
            </p>
            <p className="mt-1.5 text-[12px] leading-5 text-ink/80">{data.live.summary}</p>
            {data.live.warnings.length > 0 ? (
              <p className="mt-2 text-[11px] leading-4 text-nodata">{data.live.warnings.join("，")}</p>
            ) : null}
          </section>

          {/* 入场/硬信号：价位与时间，周期写清楚，不再让用户去别的周期找不存在的标注 */}
          {data.live.signal ? (
            <TradePlan signal={data.live.signal} sourceTf={data.levels?.sourceTf} />
          ) : null}

          {/* 曾经出现过、现在已经不在入场栏的信号 */}
          {history.length > 0 ? (
            <section className="rounded-xl border border-line bg-paper">
              <h2 className="border-b border-line px-3.5 py-2.5 text-[12px] font-medium text-muted">
                近期信号 · {history.length} 条
              </h2>
              <ol className="divide-y divide-line-soft">
                {history.map((item) => (
                  <li key={item.key} className="px-3.5 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[12px] font-medium text-ink">
                        {item.side === "long" ? "多" : item.side === "short" ? "空" : "—"} · {item.layer}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted">
                        {item.status === "active" ? "进行中" : `${item.closedAt ?? ""} ${historyOutcomeLabel(item)}`}
                      </span>
                    </div>
                    {item.entryFirstAt ? (
                      <p className="num mt-1 text-[11px] text-muted">检测到入场 {item.entryFirstAt}</p>
                    ) : (
                      <p className="num mt-1 text-[11px] text-muted">首次识别 {item.openedAt}</p>
                    )}
                    <div className="num mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-ink/80">
                      {item.entry != null ? <span>入场 {trimPrice(item.entry)}</span> : null}
                      {item.stop != null ? <span>止损 {trimPrice(item.stop)}</span> : null}
                      {item.targets.slice(0, 1).map((target) => (
                        <span key={target.price}>目标 {trimPrice(target.price)}</span>
                      ))}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {data.live.column !== "ENTRY" && data.live.column !== "HARD_SIGNAL" && data.live.nextAction ? (
            <p className="px-1 text-[11px] leading-5 text-muted">{data.live.nextAction}</p>
          ) : null}
          <p className="px-1 text-[11px] leading-5 text-muted">个人研究记录，不是下单指令。价格以你的交易终端为准。</p>
        </aside>
      </main>
    </div>
  );
}
