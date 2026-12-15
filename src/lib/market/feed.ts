import { DEFAULT_CONFIG, type ScanConfig } from "../config";
import type { TickQuote } from "../quote";
import { usCashOpen } from "../sessions";
import { shanghaiDateParts } from "../time";
import type { Bar, Instrument, Timeframe } from "../types";
import { loadYahooBars } from "./yahoo";
import {
  monthCodes,
  parseAShareHq,
  parseAShareKLine,
  parseOkxCandles,
  parseSinaHq,
  parseSinaJsonp,
  pickMain,
  sinaToBars,
  type HqQuote,
} from "./parse";

const UA = "Mozilla/5.0 (compatible; keyshotvv-workbench/1.0)";

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 180 * 2 ** attempt));
    }
  }
  throw last instanceof Error ? last : new Error("行情请求失败");
}

async function readText(url: string, headers: HeadersInit, timeoutMs: number, encoding?: string): Promise<string> {
  const response = await request(url, { headers }, timeoutMs);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!encoding) return response.text();
  const bytes = await response.arrayBuffer();
  return new TextDecoder(encoding).decode(bytes);
}

export async function lookupOkxSwap(instId: string): Promise<{ instId: string; state: string } | null> {
  const url = `https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(instId)}`;
  const text = await withRetry(() => readText(url, { "User-Agent": UA }, 12000), 2);
  const parsed = JSON.parse(text) as { code?: string; data?: { instId?: string; state?: string }[] };
  if (parsed.code !== "0" || !Array.isArray(parsed.data)) return null;
  const row = parsed.data.find((item) => item.instId === instId);
  if (!row?.instId) return null;
  return { instId: row.instId, state: row.state ?? "" };
}

export async function fetchOkxTickers(instIds: string[]): Promise<Map<string, TickQuote>> {
  const wanted = new Set(instIds);
  const found = new Map<string, TickQuote>();
  if (wanted.size === 0) return found;
  const text = await withRetry(() =>
    readText("https://www.okx.com/api/v5/market/tickers?instType=SWAP", { "User-Agent": UA }, 12000),
  );
  const parsed = JSON.parse(text) as { code?: string; data?: { instId?: string; last?: string; ts?: string }[] };
  if (parsed.code !== "0" || !Array.isArray(parsed.data)) return found;
  for (const row of parsed.data) {
    if (!row.instId || !wanted.has(row.instId)) continue;
    const last = Number(row.last);
    const ts = Number(row.ts);
    if (last > 0 && ts > 0) found.set(row.instId, { last, ts });
  }
  return found;
}

/** One contract only. The bulk tickers endpoint downloads the whole SWAP board. */
export async function fetchOkxTicker(instId: string): Promise<TickQuote | null> {
  if (!instId) return null;
  const url = `https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`;
  const text = await withRetry(() => readText(url, { "User-Agent": UA }, 8000), 2);
  const parsed = JSON.parse(text) as { code?: string; data?: { instId?: string; last?: string; ts?: string }[] };
  const row = parsed.code === "0" ? parsed.data?.[0] : undefined;
  if (!row) return null;
  const last = Number(row.last);
  const ts = Number(row.ts);
  return last > 0 && ts > 0 ? { last, ts } : null;
}

export async function fetchHq(codes: string[]): Promise<HqQuote[]> {
  const quotes: HqQuote[] = [];
  for (let i = 0; i < codes.length; i += 30) {
    const batch = codes.slice(i, i + 30);
    const url = `https://hq.sinajs.cn/list=${batch.map((code) => `nf_${code}`).join(",")}`;
    const text = await withRetry(() =>
      readText(url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA }, 8000, "gbk"),
    );
    quotes.push(...parseSinaHq(text));
  }
  return quotes;
}

export async function fetchAShareHq(codes: string[]): Promise<HqQuote[]> {
  const quotes: HqQuote[] = [];
  for (let i = 0; i < codes.length; i += 30) {
    const batch = codes.slice(i, i + 30);
    const url = `https://hq.sinajs.cn/list=${batch.join(",")}`;
    const text = await withRetry(() =>
      readText(url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA }, 8000, "gbk"),
    );
    quotes.push(...parseAShareHq(text));
  }
  return quotes;
}

/** Quotes a single instrument needs, in the shape the row/page builder expects. */
export interface QuoteBundle {
  quotes: HqQuote[];
  aShareQuotes: HqQuote[];
  tickers: Map<string, TickQuote>;
}

export const EMPTY_QUOTE_BUNDLE: QuoteBundle = { quotes: [], aShareQuotes: [], tickers: new Map() };

export async function fetchQuoteBundle(instrument: Instrument, contract: string): Promise<QuoteBundle> {
  if (instrument.kind === "yahoo") return EMPTY_QUOTE_BUNDLE;
  if (instrument.kind === "okx_swap") {
    const instId = instrument.okxInstId ?? contract;
    const tick = await fetchOkxTicker(instId);
    return { quotes: [], aShareQuotes: [], tickers: tick ? new Map([[instId, tick]]) : new Map() };
  }
  if (instrument.kind === "a_share") {
    return { quotes: [], aShareQuotes: await fetchAShareHq([contract]), tickers: new Map() };
  }
  return { quotes: await fetchHq([contract]), aShareQuotes: [], tickers: new Map() };
}

async function fetchAShareKLine(
  code: string,
  scale: "240" | "60" | "15" | "5",
  tf: Timeframe,
  now: Date,
  limit: number,
): Promise<Bar[]> {
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${encodeURIComponent(code)}&scale=${scale}&ma=no&datalen=${limit}`;
  const text = await withRetry(() => readText(url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA }, 12000), 2);
  return sinaToBars(parseAShareKLine(text), code, tf, now);
}

export function candidateCodes(instrument: Instrument, now: Date): string[] {
  if (instrument.kind === "a_share") return [instrument.snapshotContract];
  if (instrument.kind !== "futures") return [];
  const { year, month } = shanghaiDateParts(now);
  const codes = monthCodes(year, month, 8, "yymm").map((code) => `${instrument.root}${code}`);
  if (instrument.venue === "CZCE") {
    for (const code of monthCodes(year, month, 8, "ymm")) codes.push(`${instrument.root}${code}`);
  }
  return codes;
}

export function contractFromQuotes(
  instrument: Instrument,
  quotes: HqQuote[],
  codes: string[],
): { code: string; quality: "main" | "degraded"; note: string } {
  if (instrument.kind === "okx_swap") {
    return { code: instrument.okxInstId ?? instrument.snapshotContract, quality: "main", note: "OKX 永续，公开行情" };
  }
  if (instrument.kind === "yahoo") {
    return { code: instrument.snapshotContract, quality: "main", note: "Yahoo Finance 公开行情" };
  }
  if (instrument.kind === "a_share") {
    return { code: instrument.snapshotContract, quality: "main", note: "A 股按代码直取，没有换月" };
  }
  const wanted = new Set(codes);
  const main = pickMain(quotes.filter((quote) => wanted.has(quote.code)));
  if (main) return { code: main.code, quality: "main", note: `按成交量选主力，成交量 ${main.volume || "—"}` };
  return { code: `${instrument.root}0`, quality: "degraded", note: "候选月码没有成交，改用连续合约" };
}

export async function resolveContract(
  instrument: Instrument,
  now: Date,
): Promise<{ code: string; quality: "main" | "degraded"; note: string }> {
  if (instrument.kind === "okx_swap" || instrument.kind === "a_share" || instrument.kind === "yahoo") {
    return contractFromQuotes(instrument, [], []);
  }
  const codes = candidateCodes(instrument, now);
  try {
    const quotes = await fetchHq(codes);
    return contractFromQuotes(instrument, quotes, codes);
  } catch (error) {
    const message = error instanceof Error ? error.message : "主力查询失败";
    return { code: instrument.snapshotContract, quality: instrument.contractQuality, note: `主力查询失败（${message}），沿用快照合约` };
  }
}

function sinaDateToken(now: Date): string {
  const { year, month, day } = shanghaiDateParts(now);
  return `${year}_${String(month).padStart(2, "0")}_${String(day).padStart(2, "0")}`;
}

/**
 * Sina's per-contract daily endpoint can lag behind: on 2026-12-07 the SS2701
 * daily series still ended at 12-04 while SS0 and the minute endpoints were
 * current. The continuous contract is always the freshest daily series, and
 * for the active delivery month its bars match the specific contract, so
 * daily bars are read from <root>0 and minute lines stay on the resolved
 * contract.
 */
export function dailyContractFor(contract: string): string {
  if (!/\d/.test(contract) || contract.endsWith("0")) return contract;
  return `${contract.replace(/\d+$/, "")}0`;
}

async function fetchSinaDaily(contract: string, now: Date, limit: number): Promise<Bar[]> {
  const dailyContract = dailyContractFor(contract);
  const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_=/InnerFuturesNewService.getDailyKLine?symbol=${encodeURIComponent(dailyContract)}&type=${sinaDateToken(now)}`;
  const text = await withRetry(() => readText(url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA }, 12000), 2);
  // getDailyKLine returns the full history; the continuous contract (e.g. J0)
  // stitches a decade together, which would feed 2011 bars into the swing
  // detector. Keep only the window the engine is actually allowed to look at.
  return sinaToBars(parseSinaJsonp(text), contract, "1d", now).slice(-limit);
}

async function fetchSinaMinutes(contract: string, type: "60" | "15" | "5", tf: Timeframe, now: Date): Promise<Bar[]> {
  const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/=/InnerFuturesNewService.getFewMinLine?symbol=${encodeURIComponent(contract)}&type=${type}`;
  const text = await withRetry(() => readText(url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA }, 12000), 2);
  return sinaToBars(parseSinaJsonp(text), contract, tf, now);
}

async function fetchOkx(instId: string, bar: string, tf: Timeframe, limit: number): Promise<Bar[]> {
  const url = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${limit}`;
  const text = await withRetry(() => readText(url, { "User-Agent": UA }, 12000), 2);
  return parseOkxCandles(text, instId, tf);
}

export interface FeedBars {
  barsByTf: Partial<Record<Timeframe, Bar[]>>;
  missing: Timeframe[];
  notes: string[];
  /** Symbol that actually returned bars, when a Yahoo fallback was used. */
  contract?: string;
  quality?: "main" | "degraded";
  quote?: TickQuote;
}

export async function fetchBars(
  instrument: Instrument,
  contract: string,
  now: Date,
  cfg: ScanConfig = DEFAULT_CONFIG,
): Promise<FeedBars> {
  if (instrument.kind === "yahoo") return loadYahooBars(instrument, now);

  const missing: Timeframe[] = [];
  const notes: string[] = [];
  const barsByTf: Partial<Record<Timeframe, Bar[]>> = {};

  const jobs: { tf: Timeframe; run: () => Promise<Bar[]> }[] = [];
  if (instrument.kind === "a_share") {
    const code = instrument.snapshotContract;
    jobs.push(
      { tf: "1d", run: () => fetchAShareKLine(code, "240", "1d", now, cfg.okxBarsLimit) },
      { tf: "60m", run: () => fetchAShareKLine(code, "60", "60m", now, cfg.okxBarsLimit) },
      { tf: "15m", run: () => fetchAShareKLine(code, "15", "15m", now, cfg.okxBarsLimit) },
      { tf: "5m", run: () => fetchAShareKLine(code, "5", "5m", now, cfg.okxBarsLimit) },
    );
    notes.push(`新浪 A 股公开 K 线 ${code}。日线用 scale=240，信号只用已收盘 K。${instrument.notes ?? ""}`);
  } else if (instrument.kind === "okx_swap") {
    const id = instrument.okxInstId ?? contract;
    jobs.push(
      { tf: "1d", run: () => fetchOkx(id, cfg.okxDailyBarParam, "1d", cfg.okxBarsLimit) },
      { tf: "4H", run: () => fetchOkx(id, "4H", "4H", cfg.okxBarsLimit) },
      { tf: "1H", run: () => fetchOkx(id, "1H", "1H", cfg.okxBarsLimit) },
      { tf: "15m", run: () => fetchOkx(id, "15m", "15m", cfg.okxBarsLimit) },
      { tf: "5m", run: () => fetchOkx(id, "5m", "5m", cfg.okxBarsLimit) },
    );
    notes.push(`OKX 公开 K 线 ${id}。日线用 ${cfg.okxDailyBarParam}（上海时间 0 点切日）。信号只用已收盘 K。`);
    if (instrument.relatedGroup === "us_tech" && !usCashOpen(now)) {
      notes.push("美股永续不是交易所现货。现在不是现金时段，不要当成正规盘中。");
    }
  } else {
    jobs.push(
      { tf: "1d", run: () => fetchSinaDaily(contract, now, cfg.okxBarsLimit) },
      { tf: "60m", run: () => fetchSinaMinutes(contract, "60", "60m", now) },
      { tf: "15m", run: () => fetchSinaMinutes(contract, "15", "15m", now) },
      { tf: "5m", run: () => fetchSinaMinutes(contract, "5", "5m", now) },
    );
    notes.push(`新浪 InnerFuturesNewService ${contract}。公开行情，可能延迟。`);
  }

  await Promise.all(
    jobs.map(async (job) => {
      try {
        const bars = await job.run();
        if (bars.length === 0) missing.push(job.tf);
        else barsByTf[job.tf] = bars;
      } catch {
        missing.push(job.tf);
      }
    }),
  );
  return { barsByTf, missing, notes };
}
