import type { TickQuote } from "../quote";
import { formatShanghai } from "../time";
import type { Bar, Instrument, Timeframe } from "../types";

/**
 * Yahoo chart API, probed 2026-12-16 (Asia/Shanghai) against query1:
 *
 * | Symbol | 5m / 5d | 15m / 5d | 60m / 1mo | Choice |
 * |---|---|---|---|---|
 * | EURUSD=X GBPUSD=X USDJPY=X AUDUSD=X NZDUSD=X USDCHF=X | yes | yes | yes | primary |
 * | NQ=F | 1310 bars | 438 | 578 | primary for US Tech 100 (CME, fuller than the cash index) |
 * | ^NDX | 359 | 121 | 143 | fallback if NQ=F is empty |
 * | NIY=F | 1309 | 438 | 578 | primary for Japan 225 (CME Nikkei future; overnight bars exist) |
 * | ^N225 | 391 | 131 | 148 | fallback; Osaka cash hours only |
 * | CL=F | 1311 | 438 | 578 | primary for WTI |
 *
 * Every symbol above returned intraday bars on the first host. None had to fall back.
 * `60m` and `1h` returned the same bar counts; the feed asks for `60m`.
 */

const YAHOO_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const HOSTS = ["query1", "query2"] as const;

const JOBS: { tf: Timeframe; interval: "5m" | "15m" | "60m"; range: string }[] = [
  { tf: "60m", interval: "60m", range: "1mo" },
  { tf: "15m", interval: "15m", range: "5d" },
  { tf: "5m", interval: "5m", range: "5d" },
];

const DELAYED_ROOTS = new Set(["NQ", "NDX", "NIY", "N225", "CL"]);

export class YahooLimitError extends Error {
  readonly limited = true;
}

export interface YahooMeta {
  symbol: string;
  price?: number;
  /** Exchange quote time in epoch milliseconds, when Yahoo sent one. */
  timeMs?: number;
}

export interface YahooParseResult {
  bars: Bar[];
  meta: YahooMeta;
}

interface YahooChartBody {
  chart?: {
    result?: YahooResult[] | null;
    error?: { description?: string; code?: string } | null;
  };
}

interface YahooResult {
  meta?: {
    symbol?: string;
    regularMarketPrice?: number;
    regularMarketTime?: number;
  };
  timestamp?: number[];
  indicators?: {
    quote?: {
      open?: (number | null)[];
      high?: (number | null)[];
      low?: (number | null)[];
      close?: (number | null)[];
      volume?: (number | null)[];
    }[];
  };
}

function intervalSec(tf: Timeframe): number {
  if (tf === "5m") return 300;
  if (tf === "15m") return 900;
  if (tf === "60m" || tf === "1H") return 3600;
  return 86400;
}

/** Index and oil futures. FX spot quotes are not tagged with this sentence. */
export function yahooDelayNote(root: string): string | null {
  if (!DELAYED_ROOTS.has(root)) return null;
  return "指数和原油期货可能延迟，经纪商 CFD 报价会差几个点。";
}

/**
 * Turn a Yahoo chart payload into Shanghai bars.
 * Timestamps are unix seconds. Completed bars open on the interval; the live
 * bar's timestamp is "now", so it is floored back to the interval open and
 * left unconfirmed. Null OHLC rows are dropped.
 */
export function parseYahooChart(body: string, contract: string, timeframe: Timeframe, now: Date = new Date()): YahooParseResult {
  let parsed: YahooChartBody;
  try {
    parsed = JSON.parse(body) as YahooChartBody;
  } catch {
    throw new Error("Yahoo 行情不是 JSON");
  }
  const chart = parsed.chart;
  if (!chart) throw new Error("Yahoo 行情没有 chart");
  if (chart.error) {
    throw new Error(chart.error.description || chart.error.code || "Yahoo 没有这只行情");
  }
  const result = Array.isArray(chart.result) ? chart.result[0] : undefined;
  if (!result) return { bars: [], meta: { symbol: contract } };

  const metaIn = result.meta ?? {};
  const symbol = metaIn.symbol || contract;
  const price = typeof metaIn.regularMarketPrice === "number" && metaIn.regularMarketPrice > 0 ? metaIn.regularMarketPrice : undefined;
  const timeMs =
    typeof metaIn.regularMarketTime === "number" && metaIn.regularMarketTime > 0
      ? metaIn.regularMarketTime > 10_000_000_000
        ? metaIn.regularMarketTime
        : metaIn.regularMarketTime * 1000
      : undefined;
  const quote = result.indicators?.quote?.[0];
  const stamps = result.timestamp ?? [];
  const step = intervalSec(timeframe);
  const nowMs = now.getTime();
  const byOpen = new Map<string, Bar>();

  for (let index = 0; index < stamps.length; index++) {
    const stamp = stamps[index];
    if (typeof stamp !== "number" || !Number.isFinite(stamp)) continue;
    const openSec = Math.floor(stamp / step) * step;
    const open = quote?.open?.[index];
    const high = quote?.high?.[index];
    const low = quote?.low?.[index];
    const close = quote?.close?.[index];
    if (open == null || high == null || low == null || close == null) continue;
    if (![open, high, low, close].every((value) => typeof value === "number" && Number.isFinite(value) && value > 0)) continue;
    if (high < low) continue;
    const openMs = openSec * 1000;
    const time = formatShanghai(new Date(openMs));
    const volumeRaw = quote?.volume?.[index];
    byOpen.set(time, {
      contract: symbol,
      timeframe,
      time,
      open,
      high,
      low,
      close,
      volume: typeof volumeRaw === "number" && Number.isFinite(volumeRaw) ? volumeRaw : 0,
      confirm: openMs + step * 1000 <= nowMs,
      source: "yahoo",
    });
  }

  const bars = [...byOpen.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  return { bars, meta: { symbol, price, timeMs } };
}

async function readYahoo(url: string): Promise<{ status: number; body: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": YAHOO_UA, Accept: "application/json" },
      signal: ctrl.signal,
      cache: "no-store",
    });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("Yahoo 请求超时");
    throw error instanceof Error ? error : new Error("Yahoo 行情请求失败");
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooChart(symbol: string, interval: string, range: string): Promise<string> {
  let limited = false;
  let lastError: Error | null = null;
  for (const host of HOSTS) {
    const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}`;
    try {
      const { status, body } = await readYahoo(url);
      if (status === 429 || status === 503) {
        limited = true;
        lastError = new Error(`HTTP ${status}`);
        continue;
      }
      if (status >= 200 && status < 300) return body;
      if (body.includes('"chart"')) return body;
      lastError = new Error(`HTTP ${status}`);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error("Yahoo 行情请求失败");
    }
  }
  if (limited) throw new YahooLimitError("Yahoo 限流");
  throw lastError ?? new Error("Yahoo 行情请求失败");
}

export interface YahooLoad {
  barsByTf: Partial<Record<Timeframe, Bar[]>>;
  missing: Timeframe[];
  notes: string[];
  contract: string;
  quality: "main" | "degraded";
  quote?: TickQuote;
}

function symbolsOf(instrument: Instrument): string[] {
  return [...new Set([instrument.snapshotContract, ...(instrument.yahooFallbacks ?? [])].filter((symbol) => symbol.length > 0))];
}

/**
 * Load 60m, 15m and 5m for the first symbol that actually has an intraday
 * series. A rate limit or an empty body tries the next host, then the next
 * symbol, and finally returns an empty feed instead of throwing.
 */
export async function loadYahooBars(instrument: Instrument, now: Date): Promise<YahooLoad> {
  const symbols = symbolsOf(instrument);
  let sawLimit = false;
  let lastError = "";

  for (let index = 0; index < symbols.length; index++) {
    const symbol = symbols[index] ?? instrument.snapshotContract;
    const loaded = await Promise.all(
      JOBS.map(async (job) => {
        try {
          const text = await fetchYahooChart(symbol, job.interval, job.range);
          const parsed = parseYahooChart(text, symbol, job.tf, now);
          return { tf: job.tf, bars: parsed.bars, meta: parsed.meta, limited: false, error: "" };
        } catch (error) {
          const limited = error instanceof YahooLimitError;
          return {
            tf: job.tf,
            bars: [] as Bar[],
            meta: { symbol } as YahooMeta,
            limited,
            error: error instanceof Error ? error.message : "Yahoo 行情请求失败",
          };
        }
      }),
    );

    const barsByTf: Partial<Record<Timeframe, Bar[]>> = {};
    const missing: Timeframe[] = [];
    let quote: TickQuote | undefined;
    for (const row of loaded) {
      if (row.limited) sawLimit = true;
      if (row.error) lastError = row.error;
      if (row.bars.length === 0) missing.push(row.tf);
      else barsByTf[row.tf] = row.bars;
      if (row.meta.price && row.meta.timeMs && (!quote || row.meta.timeMs >= quote.ts)) {
        quote = { last: row.meta.price, ts: row.meta.timeMs };
      }
    }

    const usable = (barsByTf["15m"]?.length ?? 0) > 0 || (barsByTf["60m"]?.length ?? 0) > 0;
    if (!usable) continue;

    const degraded = index > 0;
    const when = quote ? formatShanghai(new Date(quote.ts), false) : null;
    const delay = yahooDelayNote(instrument.root);
    const notes = [
      `Yahoo Finance ${symbol}${degraded ? "（主代码没有日内数据，改用备用）" : ""}${when ? `。更新 ${when} 上海` : ""}。${delay ?? ""}`,
    ];
    if (missing.length > 0) notes.push(`${missing.map((tf) => tf).join("、")} 没拉到，其余周期照常扫。`);
    return {
      barsByTf,
      missing,
      notes,
      contract: symbol,
      quality: degraded ? "degraded" : "main",
      quote,
    };
  }

  const why = sawLimit ? "Yahoo 限流，这只标为缺数据，不编造价格。" : "Yahoo 没有返回 1 小时或 15 分钟 K 线，这只标为缺数据。";
  return {
    barsByTf: {},
    missing: ["60m", "15m", "5m"],
    notes: [lastError ? `${why}（${lastError}）` : why],
    contract: instrument.snapshotContract,
    quality: "main",
    quote: undefined,
  };
}

/** True when a 15m or 5m chart actually contains bars. Used before a symbol is saved. */
export async function lookupYahooSymbol(symbol: string): Promise<{ symbol: string; bars: number } | { error: string }> {
  const tryOne = async (interval: "15m" | "5m", tf: Timeframe) => {
    const text = await fetchYahooChart(symbol, interval, "5d");
    return parseYahooChart(text, symbol, tf, new Date());
  };
  try {
    const quarter = await tryOne("15m", "15m");
    if (quarter.bars.length >= 8) return { symbol: quarter.meta.symbol || symbol, bars: quarter.bars.length };
    const five = await tryOne("5m", "5m");
    if (five.bars.length >= 8) return { symbol: five.meta.symbol || symbol, bars: five.bars.length };
    return { error: "Yahoo 没有这只的日内 K 线，没有加入。" };
  } catch (error) {
    if (error instanceof YahooLimitError) return { error: "Yahoo 暂时限流，稍后再加。" };
    return { error: "Yahoo 没有这只的日内 K 线，没有加入。" };
  }
}
