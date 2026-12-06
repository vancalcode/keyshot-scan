import { formatShanghai, shanghaiDateParts, shanghaiToUtcMs } from "../time";
import type { Bar, Timeframe } from "../types";

export interface HqQuote {
  code: string;
  name: string;
  open: number;
  high: number;
  low: number;
  last: number;
  volume: number;
  oi: number;
  tradeDate: string;
  /** HH:mm:ss from the hq time field, when it looks like one. */
  clock: string;
  empty: boolean;
}

/** First-round field map: last=6, volume=13, oi=14, trade date=17. */
export function parseSinaHq(text: string): HqQuote[] {
  const quotes: HqQuote[] = [];
  const hqRe = /hq_str_nf_([A-Za-z0-9]+)="([^"]*)"/g;
  for (const match of text.matchAll(hqRe)) {
    const code = match[1].toUpperCase();
    const payload = match[2];
    if (!payload) {
      quotes.push({ code, name: "", open: 0, high: 0, low: 0, last: 0, volume: 0, oi: 0, tradeDate: "", clock: "", empty: true });
      continue;
    }
    const fields = payload.split(",");
    const rawClock = fields[1] ?? "";
    const clock = /^\d{5,6}$/.test(rawClock)
      ? `${rawClock.padStart(6, "0").slice(0, 2)}:${rawClock.padStart(6, "0").slice(2, 4)}:${rawClock.padStart(6, "0").slice(4, 6)}`
      : "";
    quotes.push({
      code,
      name: fields[0] ?? "",
      open: Number(fields[2] ?? 0),
      high: Number(fields[3] ?? 0),
      low: Number(fields[4] ?? 0),
      last: Number(fields[6] ?? 0),
      volume: Number(fields[13] ?? 0),
      oi: Number(fields[14] ?? 0),
      tradeDate: fields[17] ?? "",
      clock,
      empty: false,
    });
  }
  return quotes;
}

/** Sina A-share quotes: 0 name, 1 open, 2 prev close, 3 last, 4 high, 5 low, 8 volume, 30 date, 31 clock. */
export function parseAShareHq(text: string): HqQuote[] {
  const quotes: HqQuote[] = [];
  const hqRe = /hq_str_((?:sh|sz|bj)\d{6})="([^"]*)"/g;
  for (const match of text.matchAll(hqRe)) {
    const code = match[1];
    const payload = match[2];
    if (!payload) {
      quotes.push({ code, name: "", open: 0, high: 0, low: 0, last: 0, volume: 0, oi: 0, tradeDate: "", clock: "", empty: true });
      continue;
    }
    const fields = payload.split(",");
    const last = Number(fields[3] ?? 0);
    const tradeDate = fields[30] ?? "";
    const clock = fields[31] ?? "";
    // BJ quotes can come back all-zero; never turn that into a tradable price.
    if (!(last > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(tradeDate) || !/^\d{2}:\d{2}:\d{2}$/.test(clock)) {
      quotes.push({ code, name: "", open: 0, high: 0, low: 0, last: 0, volume: 0, oi: 0, tradeDate: "", clock: "", empty: true });
      continue;
    }
    quotes.push({
      code,
      name: fields[0] ?? "",
      open: Number(fields[1] ?? 0) || 0,
      high: Number(fields[4] ?? 0) || 0,
      low: Number(fields[5] ?? 0) || 0,
      last,
      volume: Number(fields[8] ?? 0) || 0,
      oi: 0,
      tradeDate,
      clock,
      empty: false,
    });
  }
  return quotes;
}

interface AShareK {
  day?: string;
  open?: string;
  high?: string;
  low?: string;
  close?: string;
  volume?: string;
}

/** Sina CN_MarketData K-line rows use long field names; map them onto SinaK. */
export function parseAShareKLine(text: string): SinaK[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const rows: SinaK[] = [];
  for (const item of parsed as AShareK[]) {
    if (!item?.day) continue;
    const day = item.day.replace("T", " ").trim();
    rows.push({
      d: day === "0000-00-00 00:00:00" ? undefined : day.endsWith(" 00:00:00") ? day.slice(0, 10) : day,
      o: item.open,
      h: item.high,
      l: item.low,
      c: item.close,
      v: item.volume,
    });
  }
  return rows;
}

export function pickMain(quotes: HqQuote[]): HqQuote | null {
  const live = quotes.filter((quote) => !quote.empty && (quote.volume > 0 || quote.oi > 0 || quote.last > 0));
  if (live.length === 0) return null;
  return live.slice().sort((a, b) => b.volume - a.volume || b.oi - a.oi)[0] ?? null;
}

export interface SinaK {
  d?: string;
  o?: string;
  h?: string;
  l?: string;
  c?: string;
  v?: string;
  p?: string;
}

export function parseSinaJsonp(text: string): SinaK[] {
  const stripped = text.replace(/\/\*<script[\s\S]*?<\/script>\*\//g, "");
  const start = stripped.indexOf("(");
  const end = stripped.lastIndexOf(")");
  if (start < 0 || end <= start) return [];
  const body = stripped.slice(start + 1, end).trim();
  if (!body || body === "null") return [];
  const parsed = JSON.parse(body) as unknown;
  return Array.isArray(parsed) ? (parsed as SinaK[]) : [];
}

/**
 * Sina has no confirm flag, so infer it instead of trusting every row.
 * Intraday bars end at their timestamp (Shanghai); today's daily bar is only
 * treated as closed once its trading day has passed. Unfinished bars stay
 * plottable but can never become a hard signal.
 */
export function sinaToBars(rows: SinaK[], contract: string, timeframe: Timeframe, now: Date = new Date()): Bar[] {
  const { year, month, day } = shanghaiDateParts(now);
  const today = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const nowMs = now.getTime();
  const bars: Bar[] = [];
  for (const row of rows) {
    if (!row.d) continue;
    const open = Number(row.o);
    const high = Number(row.h);
    const low = Number(row.l);
    const close = Number(row.c);
    if (![open, high, low, close].every(Number.isFinite)) continue;
    const intraday = row.d.includes(" ");
    const endMs = shanghaiToUtcMs(row.d);
    const confirm = intraday ? endMs > 0 && endMs < nowMs : row.d.slice(0, 10) < today;
    bars.push({
      contract,
      timeframe,
      time: row.d,
      open,
      high,
      low,
      close,
      volume: Number(row.v ?? 0) || 0,
      oi: row.p != null ? Number(row.p) : undefined,
      confirm,
      source: "sina",
    });
  }
  return bars.sort((a, b) => (a.time < b.time ? -1 : 1));
}

interface OkxEnvelope {
  code?: string;
  data?: string[][];
}

export function parseOkxCandles(body: string, contract: string, timeframe: Timeframe): Bar[] {
  const parsed = JSON.parse(body) as OkxEnvelope;
  if (parsed.code !== "0" || !Array.isArray(parsed.data)) {
    throw new Error(`OKX 行情没有返回 ${contract} ${timeframe}`);
  }
  const bars: Bar[] = [];
  for (const row of parsed.data) {
    const ms = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    if (![ms, open, high, low, close].every(Number.isFinite)) continue;
    const stamp = formatShanghai(new Date(ms));
    bars.push({
      contract,
      timeframe,
      time: timeframe === "1d" ? stamp.slice(0, 10) : stamp,
      open,
      high,
      low,
      close,
      volume: Number(row[5] ?? 0) || 0,
      confirm: row[8] === "1",
      source: "okx",
    });
  }
  return bars.sort((a, b) => (a.time < b.time ? -1 : 1));
}

export function monthCodes(year: number, month: number, ahead: number, style: "yymm" | "ymm"): string[] {
  const codes: string[] = [];
  for (let i = 0; i <= ahead; i++) {
    const index = year * 12 + (month - 1) + i;
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    const mm = String(m).padStart(2, "0");
    codes.push(style === "yymm" ? `${String(y).slice(-2)}${mm}` : `${String(y).slice(-1)}${mm}`);
  }
  return codes;
}
