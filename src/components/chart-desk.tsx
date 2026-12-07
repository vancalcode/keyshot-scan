"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { chartLinesFor, chartMarkersFor, isTradeTimeframe } from "@/lib/chart-filter";
import { tfLabel, trimPrice } from "@/lib/format";
import { ema } from "@/lib/indicators";
import { shanghaiToUtcMs, formatShanghai } from "@/lib/time";
import type { Candle, ChartLevels, PriceLine } from "@/lib/types";
import type { IChartApi, ISeriesApi, SeriesMarker, Time, UTCTimestamp } from "lightweight-charts";

type Tf = "1d" | "60m" | "15m" | "5m";

/** EMA periods drawn on every timeframe. */
const EMA_LINES: { period: 5 | 20 | 60; color: string }[] = [
  { period: 5, color: "#c97a1f" },
  { period: 20, color: "#2f5270" },
  { period: 60, color: "#7b5ea7" },
];

const LINE_COLOR: Record<PriceLine["kind"], string> = {
  eq: "#8a5a12",
  entry: "#1b1815",
  observation: "#2f5270",
  stop: "#a32b1e",
  target: "#1b6647",
};

function chartTime(candle: Candle, tf: Tf): Time {
  if (tf === "1d" || candle.time.length === 10) {
    const [year, month, day] = candle.time.slice(0, 10).split("-").map(Number);
    return { year, month, day };
  }
  return Math.floor(shanghaiToUtcMs(candle.time) / 1000) as UTCTimestamp;
}

function candleMs(candle: Candle): number {
  return shanghaiToUtcMs(candle.time.length === 10 ? `${candle.time.slice(0, 10)} 00:00:00` : candle.time);
}

function snap(candles: Candle[], time: string, tf: Tf): Time | null {
  const target = shanghaiToUtcMs(time.length === 10 ? `${time} 00:00:00` : time);
  let best: Candle | null = null;
  let bestDist = Infinity;
  for (const candle of candles) {
    const dist = Math.abs(candleMs(candle) - target);
    if (dist < bestDist) {
      bestDist = dist;
      best = candle;
    }
  }
  const limit = tf === "1d" ? 36 * 3_600_000 : tf === "60m" ? 90 * 60_000 : tf === "15m" ? 30 * 60_000 : 12 * 60_000;
  if (!best || bestDist > limit) return null;
  return chartTime(best, tf);
}

function axisTitle(line: PriceLine): string {
  if (line.kind === "entry") return "入场";
  if (line.kind === "stop") return "止损";
  if (line.kind === "observation") return "观察";
  if (line.kind === "target") return line.planned ? "计划" : "目标";
  return line.title.startsWith("等高") ? "等高" : "等低";
}

function wall(time: Time): string {
  if (typeof time === "number") {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(time * 1000);
  }
  if (typeof time === "string") return time.slice(5);
  return `${String(time.month).padStart(2, "0")}-${String(time.day).padStart(2, "0")}`;
}

/**
 * lightweight-charts prints UTCTimestamp tick labels in UTC. Bars are stored as
 * real epochs, so without this the 5m axis read 02:00 for a 10:00 bar (an 8h
 * shift). Format every tick in Shanghai time instead.
 * tickMarkType: 0 year, 1 month, 2 day-of-month, 3 time, 4 time-with-seconds.
 */
function axisTick(time: Time, tickMarkType: number): string {
  if (typeof time === "number") {
    const stamp = formatShanghai(new Date(time * 1000), false);
    return tickMarkType <= 2 ? stamp.slice(5, 10) : stamp.slice(11);
  }
  if (typeof time === "string") return time.slice(5);
  return `${String(time.month).padStart(2, "0")}-${String(time.day).padStart(2, "0")}`;
}

export function ChartDesk({
  candles,
  levels,
  initialTf,
  timeframes,
  fetchedAt,
  sourceNote,
}: {
  candles: Record<Tf, Candle[]>;
  levels: ChartLevels | null;
  initialTf: Tf;
  timeframes: { id: Tf; label: string }[];
  fetchedAt: string;
  sourceNote: string;
}) {
  const [tf, setTf] = useState<Tf>(initialTf);
  const active = useMemo(() => candles[tf] ?? [], [candles, tf]);
  const seriesData = useMemo(() => {
    const seen = new Set<string>();
    const rows: { time: Time; open: number; high: number; low: number; close: number }[] = [];
    for (const candle of active) {
      const time = chartTime(candle, tf);
      const key = typeof time === "object" ? `${time.year}-${time.month}-${time.day}` : String(time);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ time, open: candle.open, high: candle.high, low: candle.low, close: candle.close });
    }
    return rows;
  }, [active, tf]);
  const emaSeries = useMemo(() => {
    const closes = seriesData.map((row) => row.close);
    return { 5: ema(closes, 5), 20: ema(closes, 20), 60: ema(closes, 60) };
  }, [seriesData]);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el || seriesData.length === 0) return;
    let chart: IChartApi | null = null;
    let disposed = false;
    (async () => {
      const lc = await import("lightweight-charts");
      if (disposed || !host.current) return;
      const created = lc.createChart(host.current, {
        autoSize: true,
        layout: {
          background: { type: lc.ColorType.Solid, color: "#fbf8f2" },
          textColor: "#5f574e",
          fontFamily: '"PingFang SC","Hiragino Sans GB","Noto Sans SC","Microsoft YaHei",sans-serif',
          fontSize: 12,
          attributionLogo: false,
        },
        grid: {
          vertLines: { color: "#e8e0d3" },
          horzLines: { color: "#e8e0d3" },
        },
        rightPriceScale: { borderColor: "#ddd3c4", minimumWidth: 108 },
        timeScale: {
          borderColor: "#ddd3c4",
          timeVisible: tf !== "1d",
          secondsVisible: false,
          tickMarkFormatter: axisTick,
        },
        crosshair: { mode: lc.CrosshairMode.Normal },
        localization: {
          priceFormatter: (price: number) => trimPrice(price),
          timeFormatter: (time: Time) => wall(time),
        },
      });
      if (disposed) {
        created.remove();
        return;
      }
      chart = created;
      const series = chart.addSeries(lc.CandlestickSeries, {
        upColor: "#a32b1e",
        downColor: "#1b6647",
        borderUpColor: "#a32b1e",
        borderDownColor: "#1b6647",
        wickUpColor: "#a32b1e",
        wickDownColor: "#1b6647",
        priceLineVisible: false,
        lastValueVisible: true,
      }) as ISeriesApi<"Candlestick">;
      const data = seriesData;
      series.setData(data);
      for (const item of EMA_LINES) {
        const values = emaSeries[item.period];
        const line = chart.addSeries(lc.LineSeries, {
          color: item.color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        line.setData(
          data
            .map((row, index) => ({ time: row.time, value: values[index] }))
            .filter((row) => Number.isFinite(row.value)),
        );
      }
      for (const line of chartLinesFor(levels, tf)) {
        series.createPriceLine({
          price: line.price,
          color: LINE_COLOR[line.kind],
          lineWidth: line.kind === "entry" || line.kind === "stop" ? 2 : 1,
          lineStyle: line.kind === "stop" || line.kind === "observation" || line.planned ? lc.LineStyle.Dashed : lc.LineStyle.Solid,
          // Equal levels and observations already have on-chart markers and a legend entry;
          // keeping their axis labels would stack three numbers in the same price cluster.
          axisLabelVisible: line.kind === "entry" || line.kind === "stop" || line.kind === "target",
          title: axisTitle(line),
          axisLabelColor: LINE_COLOR[line.kind],
          axisLabelTextColor: "#fbf8f2",
        });
      }
      const markers: SeriesMarker<Time>[] = [];
      const used = new Set<string>();
      for (const marker of chartMarkersFor(levels, tf)) {
        const time = snap(active, marker.time, tf);
        if (!time) continue;
        const key = typeof time === "object" ? `${time.year}-${time.month}-${time.day}` : String(time);
        if (used.has(key)) continue;
        used.add(key);
        markers.push({
          time,
          position: marker.position,
          shape: marker.kind === "signal" ? (marker.position === "belowBar" ? "arrowUp" : "arrowDown") : "circle",
          color: marker.kind === "signal" ? "#1b1815" : marker.kind === "entry" ? "#2f5270" : "#8a5a12",
          text: marker.text,
        });
      }
      markers.sort((a, b) => {
        const left = typeof a.time === "number" ? a.time : 0;
        const right = typeof b.time === "number" ? b.time : 0;
        return left - right;
      });
      lc.createSeriesMarkers(series, markers);
      const windowSize = tf === "1d" ? 90 : tf === "60m" ? 120 : 180;
      if (data.length > windowSize) {
        chart.timeScale().setVisibleLogicalRange({ from: data.length - windowSize, to: data.length + 1 });
      } else {
        chart.timeScale().fitContent();
      }
    })();
    return () => {
      disposed = true;
      chart?.remove();
    };
  }, [active, seriesData, emaSeries, levels, tf]);

  return (
    <section className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="周期">
          {timeframes.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === tf}
              onClick={() => setTf(item.id)}
              className={`rounded-lg px-2.5 py-1 text-[13px] transition-colors ${
                item.id === tf ? "bg-ink text-paper" : "text-muted hover:bg-paper hover:text-ink"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="num text-[11px] text-muted">K 线拉取 {fetchedAt}</p>
      </div>
      {active.length === 0 ? (
        <div className="flex h-[420px] items-center justify-center rounded-xl border border-dashed border-line bg-paper px-6 text-center text-[13px] text-muted lg:h-[620px]">
          这个周期没有拉到 K 线。这里不补价格。
        </div>
      ) : (
        <div ref={host} className="h-[420px] w-full rounded-xl border border-line bg-paper lg:h-[620px]" />
      )}
      {levels?.sourceTf && !isTradeTimeframe(levels, tf) ? (
        <p className="mt-2 text-[11px] leading-5 text-muted">
          当前是 {tfLabel(tf)} 图，这里只显示等点。信号 K 在 {tfLabel(levels.sourceTf)} 图
          {levels.entryTf ? `，入场在 ${tfLabel(levels.entryTf)} 图` : ""}——切到对应那一栏才看得到。
        </p>
      ) : null}
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-muted">
        {EMA_LINES.map((item) => {
          const values = emaSeries[item.period];
          const value = values.length > 0 ? values[values.length - 1] : undefined;
          return (
            <span key={item.period} className="inline-flex items-center gap-1.5">
              <i className="inline-block h-3 w-3 rounded-full" style={{ background: item.color }} />
              EMA{item.period}
              {value != null && Number.isFinite(value) ? <span className="num">{trimPrice(value)}</span> : null}
            </span>
          );
        })}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-muted">
        {chartLinesFor(levels, tf).map((line) => (
          <span key={`${line.kind}-${line.price}`} className="inline-flex items-center gap-1.5">
            <i className="inline-block h-2 w-2 rounded-full" style={{ background: LINE_COLOR[line.kind] }} />
            {line.title}
          </span>
        ))}
        {levels == null ? <span>当前 K 线没有可标注的等点、入场或观察位。</span> : null}
      </div>
      <p className="mt-1.5 text-[11px] leading-5 text-muted">{sourceNote}</p>
    </section>
  );
}
