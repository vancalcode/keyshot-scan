import { aSharePriceLimit } from "./ashare";
import { instrumentsInGroup, marketGroupOf, type MarketGroup } from "./markets";
import { shanghaiDateParts } from "./time";
import type { AShareBoard, Instrument } from "./types";
import { WATCHLIST } from "./watchlist";

/** Usual domestic sessions. Not an exchange holiday calendar. Lunch and the morning break stay inside the day window so a 5-minute poll does not stop. */
export type NightSession = "none" | "23:00" | "01:00";

const NIGHT: Record<string, NightSession> = {
  JD: "23:00",
  JM: "23:00",
  I: "23:00",
  A: "23:00",
  M: "23:00",
  LH: "none",
  SR: "23:00",
  RU: "23:00",
  P: "23:00",
  SN: "01:00",
  NI: "01:00",
  EC: "none",
  UR: "23:00",
  SS: "01:00",
  LC: "23:00",
  MA: "23:00",
  CU: "01:00",
};

export const REFRESH_MS = 5 * 60 * 1000;
export const FEED_STALE_MS = 20 * 60 * 1000;
export const FEED_RECHECK_MS = 15 * 60 * 1000;

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const WEEKDAY_LABEL = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export interface ShanghaiClock {
  year: number;
  month: number;
  day: number;
  weekday: number;
  minutes: number;
}

export function shanghaiClock(date: Date): ShanghaiClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: WEEKDAY_INDEX[get("weekday")] ?? 0,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

export function nightSession(root: string): NightSession {
  return NIGHT[root] ?? "none";
}

export function futuresInSession(root: string, now: Date): boolean {
  const clock = shanghaiClock(now);
  const { weekday, minutes } = clock;
  if (weekday >= 1 && weekday <= 5 && minutes >= 9 * 60 && minutes < 15 * 60) return true;
  const night = nightSession(root);
  if (night === "none") return false;
  const evening = weekday === 0 || (weekday >= 1 && weekday <= 5);
  if (evening && minutes >= 21 * 60 && minutes < 23 * 60) return true;
  if (night === "01:00" && evening && minutes >= 23 * 60) return true;
  if (night === "01:00" && weekday !== 0 && minutes < 60) return true;
  return false;
}

function wall(year: number, month: number, day: number, hour: number, minute: number): Date {
  const y = String(year);
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return new Date(`${y}-${m}-${d}T${hh}:${mm}:00+08:00`);
}

export function nextFuturesOpen(root: string, now: Date): Date | null {
  if (futuresInSession(root, now)) return null;
  const night = nightSession(root);
  let best: Date | null = null;
  for (let offset = 0; offset <= 8; offset++) {
    const day = new Date(now.getTime() + offset * 86_400_000);
    const clock = shanghaiClock(day);
    const starts = [wall(clock.year, clock.month, clock.day, 9, 0)];
    if (night !== "none") starts.push(wall(clock.year, clock.month, clock.day, 21, 0));
    for (const start of starts) {
      if (start.getTime() <= now.getTime()) continue;
      if (!futuresInSession(root, start)) continue;
      if (!best || start.getTime() < best.getTime()) best = start;
    }
  }
  return best;
}

export function formatSessionWhen(when: Date, now: Date): string {
  const target = shanghaiClock(when);
  const current = shanghaiClock(now);
  const sameDay = target.year === current.year && target.month === current.month && target.day === current.day;
  const hh = String(Math.floor(target.minutes / 60)).padStart(2, "0");
  const mm = String(target.minutes % 60).padStart(2, "0");
  return sameDay ? `今天 ${hh}:${mm}` : `${WEEKDAY_LABEL[target.weekday]} ${hh}:${mm}`;
}

export function futuresGroupPlan(
  now: Date,
  list: Instrument[] = WATCHLIST,
): { open: boolean; nextLabel: string | null; ids: string[] } {
  const futures = list.filter((item) => item.kind === "futures");
  const ids = futures.filter((item) => futuresInSession(item.root, now)).map((item) => item.id);
  if (ids.length > 0) return { open: true, nextLabel: null, ids };
  let next: Date | null = null;
  for (const item of futures) {
    const open = nextFuturesOpen(item.root, now);
    if (open && (!next || open.getTime() < next.getTime())) next = open;
  }
  return { open: false, nextLabel: next ? formatSessionWhen(next, now) : null, ids: [] };
}

/** A-share cash session: 09:30–11:30, 13:00–15:00 Asia/Shanghai. No night session. */
export function aShareInSession(now: Date): boolean {
  const { weekday, minutes } = shanghaiClock(now);
  if (weekday < 1 || weekday > 5) return false;
  return (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) || (minutes >= 13 * 60 && minutes < 15 * 60);
}

export function nextAShareOpen(now: Date): Date | null {
  if (aShareInSession(now)) return null;
  let best: Date | null = null;
  for (let offset = 0; offset <= 8; offset++) {
    const day = new Date(now.getTime() + offset * 86_400_000);
    const clock = shanghaiClock(day);
    if (clock.weekday < 1 || clock.weekday > 5) continue;
    for (const [hour, minute] of [[9, 30], [13, 0]] as const) {
      const start = wall(clock.year, clock.month, clock.day, hour, minute);
      if (start.getTime() <= now.getTime()) continue;
      if (!aShareInSession(start)) continue;
      if (!best || start.getTime() < best.getTime()) best = start;
    }
  }
  return best;
}

export function aShareGroupPlan(
  now: Date,
  list: Instrument[] = WATCHLIST,
): { open: boolean; nextLabel: string | null; ids: string[] } {
  const shares = list.filter((item) => item.kind === "a_share");
  if (shares.length === 0) return { open: false, nextLabel: null, ids: [] };
  if (aShareInSession(now)) return { open: true, nextLabel: null, ids: shares.map((item) => item.id) };
  const next = nextAShareOpen(now);
  return { open: false, nextLabel: next ? formatSessionWhen(next, now) : null, ids: [] };
}

export function aShareCaution(board: AShareBoard, now: Date): string | null {
  const limit = aSharePriceLimit(board);
  const st = board === "主板" ? "，ST 为 5%" : "";
  const rule = `${board}涨跌停 ${limit}%${st}；T+1 当日不能平，涨跌停会让止损失效。`;
  return aShareInSession(now) ? rule : `${rule} 现在不是 A 股交易时段。`;
}

function newYorkClock(date: Date): { weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    weekday: WEEKDAY_INDEX[get("weekday")] ?? 0,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

export function usCashOpen(now: Date): boolean {
  const { weekday, minutes } = newYorkClock(now);
  return weekday >= 1 && weekday <= 5 && minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

/**
 * FX, index and oil week: Sunday 17:00 New York through Friday 17:00 New York.
 * In Shanghai that is about Monday 05:00 (EDT) or 06:00 (EST) until Saturday
 * at the same hour. The daily ~1h futures maintenance break stays inside the
 * window, so a 5-minute poll does not stop for it.
 */
export function fxInSession(now: Date): boolean {
  const { weekday, minutes } = newYorkClock(now);
  if (weekday === 6) return false;
  if (weekday === 0) return minutes >= 17 * 60;
  if (weekday === 5) return minutes < 17 * 60;
  return true;
}

export function nextFxOpen(now: Date): Date | null {
  if (fxInSession(now)) return null;
  let lo = now.getTime();
  let hi = now.getTime() + 3 * 86_400_000;
  if (!fxInSession(new Date(hi))) hi = now.getTime() + 6 * 86_400_000;
  if (!fxInSession(new Date(hi))) return null;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    if (fxInSession(new Date(mid))) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}

export function fxGroupPlan(
  now: Date,
  list: Instrument[] = WATCHLIST,
): { open: boolean; nextLabel: string | null; ids: string[] } {
  const rows = list.filter((item) => marketGroupOf(item) === "fx");
  if (rows.length === 0) return { open: false, nextLabel: null, ids: [] };
  if (fxInSession(now)) return { open: true, nextLabel: null, ids: rows.map((item) => item.id) };
  const next = nextFxOpen(now);
  return { open: false, nextLabel: next ? formatSessionWhen(next, now) : null, ids: [] };
}

export function fxCaution(now: Date): string | null {
  if (fxInSession(now)) return null;
  return "现在不是外汇、指数、原油的交易时段。大约周一 05:00 或 06:00 到周六同一时间（上海，随美东夏令时）。";
}

export function usSwapCaution(now: Date): string | null {
  if (usCashOpen(now)) return null;
  return "非美股现金时段，这是 OKX 永续报价，不是交易所盘中";
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")} 后刷新`;
}

export function feedIsStale(quoteAtMs: number | null, nowMs: number): boolean {
  if (quoteAtMs == null) return false;
  return nowMs - quoteAtMs > FEED_STALE_MS;
}

export function groupScanIds(group: MarketGroup, now: Date, list: Instrument[] = WATCHLIST): string[] {
  if (group === "futures") return futuresGroupPlan(now, list).ids;
  if (group === "a_share") return aShareGroupPlan(now, list).ids;
  if (group === "fx") return fxGroupPlan(now, list).ids;
  return list.filter((item) => marketGroupOf(item) === group).map((item) => item.id);
}

/**
 * Ids the background tick should scan for a group right now.
 *
 * Crypto and metals are 24×7 on OKX. US perps also trade overnight, but a
 * signal outside 09:30–16:00 New York is not an exchange-hours signal, so the
 * US group is gated on the cash session (same rule the detail page already
 * states). FX, index and oil follow the New York week (Sun 17:00–Fri 17:00).
 * Futures and A-shares use the existing session models.
 */
export function tickGroupIds(group: MarketGroup, now: Date, list: Instrument[] = WATCHLIST): string[] {
  if (group === "futures") return futuresGroupPlan(now, list).ids;
  if (group === "a_share") return aShareGroupPlan(now, list).ids;
  if (group === "fx") return fxGroupPlan(now, list).ids;
  if (group === "us") return usCashOpen(now) ? instrumentsInGroup("us", list).map((item) => item.id) : [];
  return instrumentsInGroup(group, list).map((item) => item.id);
}

/** Cheapest groups first so a slow futures scan cannot starve the 24×7 ones. */
const TICK_GROUP_ORDER: MarketGroup[] = ["crypto", "metals", "us", "fx", "a_share", "futures"];

export function openGroups(now: Date, list: Instrument[] = WATCHLIST): MarketGroup[] {
  return TICK_GROUP_ORDER.filter((group) => tickGroupIds(group, now, list).length > 0);
}

export function groupIsOpenAt(group: MarketGroup, now: Date, list: Instrument[] = WATCHLIST): boolean {
  return tickGroupIds(group, now, list).length > 0;
}

export function instrumentRefreshable(instrument: Instrument, now: Date, quoteAtMs: number | null): boolean {
  const group = marketGroupOf(instrument);
  if (group === "futures") return futuresInSession(instrument.root, now);
  if (group === "a_share") return aShareInSession(now);
  if (group === "fx") return fxInSession(now);
  if (quoteAtMs != null && feedIsStale(quoteAtMs, now.getTime())) return false;
  return true;
}

export function shanghaiToday(date: Date): string {
  const { year, month, day } = shanghaiDateParts(date);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
