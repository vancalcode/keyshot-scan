import { DEFAULT_CONFIG, type ScanConfig } from "../config";
import { shanghaiDateParts } from "../time";
import type { Bar, Instrument, Timeframe } from "../types";
import { monthCodes, parseOkxCandles, parseSinaHq, parseSinaJsonp, pickMain, sinaToBars, type HqQuote } from "./parse";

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

export function candidateCodes(instrument: Instrument, now: Date): string[] {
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
  const wanted = new Set(codes);
  const main = pickMain(quotes.filter((quote) => wanted.has(quote.code)));
  if (main) return { code: main.code, quality: "main", note: `按成交量选主力，成交量 ${main.volume || "—"}` };
  return { code: `${instrument.root}0`, quality: "degraded", note: "候选月码没有成交，改用连续合约" };
}

export async function resolveContract(
  instrument: Instrument,
  now: Date,
): Promise<{ code: string; quality: "main" | "degraded"; note: string }> {
  if (instrument.kind === "okx_swap") return contractFromQuotes(instrument, [], []);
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

async function fetchSinaDaily(contract: string, now: Date): Promise<Bar[]> {
  const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_=/InnerFuturesNewService.getDailyKLine?symbol=${encodeURIComponent(contract)}&type=${sinaDateToken(now)}`;
  const text = await withRetry(() => readText(url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA }, 12000), 2);
  return sinaToBars(parseSinaJsonp(text), contract, "1d");
}

async function fetchSinaMinutes(contract: string, type: "60" | "15" | "5", tf: Timeframe): Promise<Bar[]> {
  const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/=/InnerFuturesNewService.getFewMinLine?symbol=${encodeURIComponent(contract)}&type=${type}`;
  const text = await withRetry(() => readText(url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA }, 12000), 2);
  return sinaToBars(parseSinaJsonp(text), contract, tf);
}

async function fetchOkx(instId: string, bar: string, tf: Timeframe, limit: number): Promise<Bar[]> {
  const url = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${encodeURIComponent(bar)}&limit=${limit}`;
  const text = await withRetry(() => readText(url, { "User-Agent": UA }, 12000), 2);
  return parseOkxCandles(text, instId, tf);
}

export async function fetchBars(
  instrument: Instrument,
  contract: string,
  now: Date,
  cfg: ScanConfig = DEFAULT_CONFIG,
): Promise<{ barsByTf: Partial<Record<Timeframe, Bar[]>>; missing: Timeframe[]; notes: string[] }> {
  const missing: Timeframe[] = [];
  const notes: string[] = [];
  const barsByTf: Partial<Record<Timeframe, Bar[]>> = {};

  const jobs: { tf: Timeframe; run: () => Promise<Bar[]> }[] = [];
  if (instrument.kind === "okx_swap") {
    const id = instrument.okxInstId ?? contract;
    jobs.push(
      { tf: "1d", run: () => fetchOkx(id, cfg.okxDailyBarParam, "1d", cfg.okxBarsLimit) },
      { tf: "4H", run: () => fetchOkx(id, "4H", "4H", cfg.okxBarsLimit) },
      { tf: "1H", run: () => fetchOkx(id, "1H", "1H", cfg.okxBarsLimit) },
      { tf: "15m", run: () => fetchOkx(id, "15m", "15m", cfg.okxBarsLimit) },
      { tf: "5m", run: () => fetchOkx(id, "5m", "5m", cfg.okxBarsLimit) },
    );
    notes.push(`OKX 公开 K 线 ${id}。日线用 ${cfg.okxDailyBarParam}（上海时间 0 点切日）。信号只用已收盘 K。`);
    if (instrument.relatedGroup === "us_tech") notes.push("美股永续不是交易所现货。休市时段不要当成正规盘中。");
  } else {
    jobs.push(
      { tf: "1d", run: () => fetchSinaDaily(contract, now) },
      { tf: "60m", run: () => fetchSinaMinutes(contract, "60", "60m") },
      { tf: "15m", run: () => fetchSinaMinutes(contract, "15", "15m") },
      { tf: "5m", run: () => fetchSinaMinutes(contract, "5", "5m") },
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
