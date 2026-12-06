import { trimPrice } from "./format";
import type { HqQuote } from "./market/parse";
import { formatShanghai, shanghaiToUtcMs } from "./time";
import type { Bar, Timeframe } from "./types";

export interface TickQuote {
  last: number;
  ts: number;
}

export function quoteLabel(price: number, at: Date, now: Date): string {
  const atText = formatShanghai(at, false);
  const nowText = formatShanghai(now, false);
  const shown = atText.slice(0, 10) === nowText.slice(0, 10) ? atText.slice(11) : atText.slice(5);
  return `${trimPrice(price)} · ${shown}`;
}

export function barInstant(bar: Bar): Date {
  const time = bar.time.length === 10 ? `${bar.time.slice(0, 10)} 00:00:00` : bar.time;
  return new Date(shanghaiToUtcMs(time));
}

/** Newest bar across timeframes. Bar time is the open; a ticker should replace this when we have one. */
export function freshestBar(barsByTf: Partial<Record<Timeframe, Bar[]>>): Bar | undefined {
  let best: Bar | undefined;
  let bestMs = -1;
  for (const bars of Object.values(barsByTf)) {
    if (!bars) continue;
    for (let index = bars.length - 1; index >= 0; index--) {
      const bar = bars[index];
      if (bar.anomaly) continue;
      const ms = barInstant(bar).getTime();
      if (ms >= bestMs) {
        best = bar;
        bestMs = ms;
      }
      break;
    }
  }
  return best;
}

export function labelFromBar(bar: Bar, now: Date): string {
  return quoteLabel(bar.close, barInstant(bar), now);
}

export function hqInstant(quote: HqQuote): Date | null {
  if (!quote.tradeDate || !quote.clock) return null;
  const ms = Date.parse(`${quote.tradeDate}T${quote.clock}+08:00`);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

export function labelFromHq(quote: HqQuote, now: Date): { label: string; atMs: number } | null {
  const at = hqInstant(quote);
  if (!at || !(quote.last > 0)) return null;
  return { label: quoteLabel(quote.last, at, now), atMs: at.getTime() };
}

export function labelFromTicker(quote: TickQuote, now: Date): { label: string; atMs: number } | null {
  if (!(quote.last > 0) || !(quote.ts > 0)) return null;
  return { label: quoteLabel(quote.last, new Date(quote.ts), now), atMs: quote.ts };
}
