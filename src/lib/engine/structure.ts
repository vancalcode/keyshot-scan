import type { ScanConfig } from "../config";
import { judgeFollow } from "./follow";
import { atr, detectChannel, findSwings, type Channel } from "../indicators";
import { tfLabel, trimPrice } from "../format";
import type { Bar, EqualLevel, EqualSide, Setup, Side, SwingPoint, TargetLevel, Timeframe } from "../types";

export interface FrameResult {
  tf: Timeframe;
  atr: number;
  tol: number;
  swings: SwingPoint[];
  eqs: EqualLevel[];
  setups: Setup[];
  channel: Channel;
  closedCount: number;
}

function tolerance(atrValue: number, price: number, cfg: ScanConfig): number {
  const raw = atrValue * cfg.eqTolAtrK;
  const min = price * cfg.eqTolMinPriceK;
  const max = atrValue * cfg.eqTolAtrCapK;
  return Math.min(Math.max(raw, min), Math.max(max, min));
}

export function clusterEquals(
  swings: SwingPoint[],
  side: EqualSide,
  tol: number,
  cfg: ScanConfig,
  tf: Timeframe,
  sep = cfg.eqMinSepBars,
  span = cfg.eqMinSpanBars,
): EqualLevel[] {
  const points = swings.filter((swing) => swing.side === side).sort((a, b) => a.price - b.price);
  if (points.length === 0) return [];
  const groups: SwingPoint[][] = [];
  for (const point of points) {
    const group = groups[groups.length - 1];
    if (!group) {
      groups.push([point]);
      continue;
    }
    const mean = group.reduce((sum, item) => sum + item.price, 0) / group.length;
    if (Math.abs(point.price - mean) <= tol) group.push(point);
    else groups.push([point]);
  }

  const levels: EqualLevel[] = [];
  for (const group of groups) {
    const ordered = group.slice().sort((a, b) => a.index - b.index);
    const kept: SwingPoint[] = [];
    for (const point of ordered) {
      const prev = kept[kept.length - 1];
      if (!prev || point.index - prev.index >= sep) kept.push(point);
    }
    if (kept.length < 2) continue;
    // Slow-drift guard: drop the oldest members until the level fits the window.
    const maxSpan = Math.max(cfg.eqMaxSpanBars, span);
    while (kept.length >= 2 && kept[kept.length - 1].index - kept[0].index > maxSpan) kept.shift();
    if (kept.length < 2) continue;
    if (kept[kept.length - 1].index - kept[0].index < span) continue;
    const price = kept.reduce((sum, item) => sum + item.price, 0) / kept.length;
    const maxDev = kept.reduce((dev, item) => Math.max(dev, Math.abs(item.price - price)), 0);
    const quality = maxDev > tol || (price > 0 && maxDev / price > 0.004) ? "messy" : "clear";
    levels.push({
      side,
      price,
      members: kept.map((item) => ({ time: item.time, price: item.price, index: item.index })),
      toleranceUsed: tol,
      quality,
      eqTf: tf,
      structureTf: null,
      discovery: "native",
    });
  }
  return levels;
}

/**
 * ICT: a liquidity pool is gone once price CLOSES through it. A wick that dips
 * below and closes back inside is a sweep (still a live setup), not a broken
 * pool. Two touches on either side of a real break are not the same equal
 * level, so split each cluster into eras. Only the newest era is alive; the
 * caller still evaluates a single-touch era so a freshly taken pool can be
 * reported as a true break.
 *
 * Uses a close, not an ATR-scaled depth: on daily bars the 1.3*ATR threshold
 * was wide enough that a 220-point close through SS2701's 13340 equal low did
 * not count, and a dead level stayed on the chart.
 */
export function splitEqualsAtBreaks(eqs: EqualLevel[], bars: Bar[]): EqualLevel[][] {
  const out: EqualLevel[][] = [];
  for (const eq of eqs) {
    const members = eq.members.slice().sort((a, b) => a.index - b.index);
    const raw: (typeof members)[] = [];
    let start = 0;
    for (let i = 1; i < members.length; i++) {
      const prev = members[i - 1];
      const curr = members[i];
      let broken = false;
      for (let k = prev.index + 1; k < curr.index; k++) {
        const bar = bars[k];
        if (!bar || !bar.confirm || bar.anomaly) continue;
        if (eq.side === "low" ? bar.close < eq.price : bar.close > eq.price) {
          broken = true;
          break;
        }
      }
      if (broken) {
        raw.push(members.slice(start, i));
        start = i;
      }
    }
    raw.push(members.slice(start));
    out.push(
      raw.map((segment) => {
        const price = segment.reduce((sum, member) => sum + member.price, 0) / segment.length;
        const maxDev = segment.reduce((dev, member) => Math.max(dev, Math.abs(member.price - price)), 0);
        const quality = maxDev > eq.toleranceUsed || (price > 0 && maxDev / price > 0.004) ? "messy" : "clear";
        return { ...eq, members: segment, price, quality };
      }),
    );
  }
  return out;
}

function signalOk(bar: Bar, side: Side, level: number, cfg: ScanConfig): boolean {
  const range = bar.high - bar.low;
  if (!(range > 0)) return false;
  const body = Math.abs(bar.close - bar.open);
  if (side === "long") {
    if (!(bar.close > level)) return false;
    const lower = Math.min(bar.open, bar.close) - bar.low;
    return lower >= cfg.signalWickRatio * range || (bar.close > bar.open && body >= cfg.signalBodyRatio * range);
  }
  if (!(bar.close < level)) return false;
  const upper = bar.high - Math.max(bar.open, bar.close);
  return upper >= cfg.signalWickRatio * range || (bar.close < bar.open && body >= cfg.signalBodyRatio * range);
}

function closesThrough(bar: Bar, side: Side, level: number): boolean {
  return side === "long" ? bar.close > level : bar.close < level;
}

interface Eval {
  complete: boolean;
  missing?: "sweep" | "signal";
  trueBreak?: boolean;
  sweepExtreme?: number;
  sweepTime?: string;
  signalTime?: string;
  signalOhlc?: [number, number, number, number];
}

/**
 * Walks every sweep event on the level and keeps the NEWEST valid signal.
 *
 * It used to return on the first event, which meant a level that swept and
 * reclaimed with a weak candle was parked at "还差收盘信号 K" forever, and a
 * level whose signal was later stopped out could never re-arm (the same dead
 * signal was returned on every scan until the level aged out). Re-arming is
 * the point: a second sweep+reclaim is a second signal.
 *
 * A later weak reclaim does NOT erase an earlier valid signal — the caller's
 * invalidation check decides whether that signal is still alive. A true break
 * still ends the level immediately.
 */
function evaluateEq(bars: Bar[], eq: EqualLevel, atrValue: number, tol: number, cfg: ScanConfig): Eval {
  const side: Side = eq.side === "low" ? "long" : "short";
  const last = eq.members.reduce((max, member) => Math.max(max, member.index), 0);
  const level = eq.price;
  const pierceEps = cfg.pierceEpsTolK * tol;
  const minDepth = cfg.minSweepDepthTolK * tol;
  const maxDepth = cfg.maxSweepDepthAtrK * atrValue;

  let latest: Eval | null = null;
  let lastComplete: Eval | null = null;

  for (let i = last + 1; i < bars.length; i++) {
    const pierced = side === "long" ? bars[i].low < level - pierceEps : bars[i].high > level + pierceEps;
    if (!pierced) continue;

    let extreme = side === "long" ? bars[i].low : bars[i].high;
    let extremeTime = bars[i].time;
    let signal: Bar | null = null;
    let signalIndex = -1;
    let consumed = 1;
    const lastK = Math.min(cfg.pierceMaxBars, bars.length - i);
    for (let k = 0; k < lastK; k++) {
      consumed = k + 1;
      const bar = bars[i + k];
      if (side === "long") {
        if (bar.low < extreme) {
          extreme = bar.low;
          extremeTime = bar.time;
        }
        if (bar.close > level) {
          signal = bar;
          signalIndex = i + k;
          break;
        }
      } else {
        if (bar.high > extreme) {
          extreme = bar.high;
          extremeTime = bar.time;
        }
        if (bar.close < level) {
          signal = bar;
          signalIndex = i + k;
          break;
        }
      }
    }

    const depth = side === "long" ? level - extreme : extreme - level;
    if (depth > maxDepth) {
      // ICT: the pool is gone once price trades through it by more than the
      // sweep-depth limit, even if it never closes back inside the window.
      // Do not skip ahead and treat a later retest as a fresh sweep (that is
      // how LH turned the 11-18 break into an 11-23 "signal").
      return { complete: false, trueBreak: true, sweepExtreme: extreme, sweepTime: extremeTime };
    }

    if (!signal) {
      i += consumed - 1;
      continue;
    }

    if (depth < minDepth) {
      i += consumed - 1;
      continue;
    }

    let chosen: Bar | null = signalOk(signal, side, level, cfg) ? signal : null;
    let chosenIndex = signalIndex;
    if (!chosen && cfg.signalExtraBars > 0) {
      const next = bars[signalIndex + 1];
      if (next && closesThrough(next, side, level) && signalOk(next, side, level, cfg)) {
        chosen = next;
        chosenIndex = signalIndex + 1;
      }
    }
    if (!chosen) {
      latest = {
        complete: false,
        missing: "signal",
        sweepExtreme: extreme,
        sweepTime: extremeTime,
        signalTime: signal.time,
        signalOhlc: [signal.open, signal.high, signal.low, signal.close],
      };
      // Resume after the reclaim bar so a later sweep can still be found.
      i = signalIndex;
      continue;
    }
    latest = {
      complete: true,
      sweepExtreme: extreme,
      sweepTime: extremeTime,
      signalTime: chosen.time,
      signalOhlc: [chosen.open, chosen.high, chosen.low, chosen.close],
    };
    lastComplete = latest;
    // Resume after the signal bar: a later sweep may be the newer signal.
    i = chosenIndex;
  }
  return lastComplete ?? latest ?? { complete: false, missing: "sweep" };
}

export function channelConflicts(channel: Channel, side: Side): boolean {
  if (!channel.active || !channel.direction) return false;
  return (channel.direction === "up" && side === "short") || (channel.direction === "down" && side === "long");
}

/**
 * Two distinct rules, both anchored to the SIGNAL candle (黄总 2026-12-07):
 * - A close beyond the signal candle's wick extreme kills the setup.
 * - A trade through the stop (that same extreme, plus a small buffer) kills it
 *   immediately, closed bar or not: an intraday wick that touches the stop is
 *   a filled stop in real trading.
 * The stop is checked first: when a bar both closes through the level and
 * trades through the stop, "stopped" is the honest label.
 */
function invalidationReason(
  closed: Bar[],
  allBars: Bar[],
  side: Side,
  signalLevel: number,
  signalTime: string,
  stop: number | undefined,
): "close" | "stop" | null {
  if (stop != null) {
    const signalIdx = allBars.findIndex((bar) => bar.time === signalTime && !bar.anomaly);
    if (signalIdx >= 0) {
      for (let i = signalIdx + 1; i < allBars.length; i++) {
        const bar = allBars[i];
        if (bar.anomaly) continue;
        if (side === "long" && bar.low <= stop) return "stop";
        if (side === "short" && bar.high >= stop) return "stop";
      }
    }
  }
  const start = closed.findIndex((bar) => bar.time === signalTime);
  if (start < 0) return null;
  for (let i = start + 1; i < closed.length; i++) {
    if (side === "long" && closed[i].close < signalLevel) return "close";
    if (side === "short" && closed[i].close > signalLevel) return "close";
  }
  return null;
}

function exhaustedAfter(bars: Bar[], side: Side, entry: number, signalTime: string, atrValue: number, cfg: ScanConfig): boolean {
  const start = bars.findIndex((bar) => bar.time === signalTime);
  if (start < 0 || atrValue <= 0) return false;
  let best = 0;
  for (let i = start; i < bars.length; i++) {
    const favorable = side === "long" ? bars[i].high - entry : entry - bars[i].low;
    best = Math.max(best, favorable);
  }
  const last = bars[bars.length - 1].close;
  const away = side === "long" ? last - entry : entry - last;
  if (best > cfg.exhaustAtrK * atrValue && away > cfg.exhaustAtrK * atrValue * 0.6) return true;
  const age = bars.length - 1 - start;
  return age > cfg.exhaustMaxBars && Math.abs(last - entry) > 1.5 * atrValue;
}

export function buildTargets(
  side: Side,
  entry: number,
  stop: number,
  signalBar: Bar,
  swings: SwingPoint[],
  eqs: EqualLevel[],
  bars: Bar[],
  tol: number,
  plannedR: number,
): TargetLevel[] {
  const risk = Math.abs(entry - stop);
  const minDist = Math.max(tol, risk * 0.4);
  const sweptThrough = (index: number, price: number) => {
    const eps = tol * 0.25;
    for (let i = index + 1; i < bars.length; i++) {
      if (side === "long" && bars[i].high > price + eps) return true;
      if (side === "short" && bars[i].low < price - eps) return true;
    }
    return false;
  };
  const beyondSignal = side === "long" ? signalBar.high : signalBar.low;
  const farEnough = (price: number) =>
    side === "long" ? price > Math.max(entry + minDist, beyondSignal) : price < Math.min(entry - minDist, beyondSignal);
  const pools: { price: number; eq: boolean }[] = [];
  for (const level of eqs) {
    if (level.quality !== "clear") continue;
    const lastMember = level.members.reduce((max, member) => Math.max(max, member.index), 0);
    if (!farEnough(level.price) || sweptThrough(lastMember, level.price)) continue;
    if (side === "long" && level.side === "high") pools.push({ price: level.price, eq: true });
    if (side === "short" && level.side === "low") pools.push({ price: level.price, eq: true });
  }
  for (const swing of swings) {
    if (!farEnough(swing.price) || sweptThrough(swing.index, swing.price)) continue;
    if (side === "long" && swing.side === "high") pools.push({ price: swing.price, eq: false });
    if (side === "short" && swing.side === "low") pools.push({ price: swing.price, eq: false });
  }
  pools.sort((a, b) => (side === "long" ? a.price - b.price : b.price - a.price));
  const picked: TargetLevel[] = [];
  const mergeGap = Math.max(tol * 2, risk * 0.35);
  for (const pool of pools) {
    if (picked.some((item) => Math.abs(item.price - pool.price) <= mergeGap)) continue;
    picked.push({
      price: pool.price,
      kind: "opposite_liquidity",
      label: pool.eq ? "目标 · 对侧等点" : "目标 · 对侧流动性",
    });
    if (picked.length >= 2) break;
  }
  if (picked.length === 0 && risk > 0) {
    picked.push({
      price: side === "long" ? entry + plannedR * risk : entry - plannedR * risk,
      kind: "planned",
      label: "计划目标",
    });
  }
  return picked;
}

function shell(eq: EqualLevel, atrValue: number, layer: Setup["layer"]): Setup {
  return {
    side: eq.side === "low" ? "long" : "short",
    layer,
    eqPrice: eq.price,
    members: eq.members.map((member) => ({ time: member.time, price: member.price })),
    tolerance: eq.toleranceUsed,
    complete: false,
    eqTf: eq.eqTf,
    structureTf: eq.structureTf ?? null,
    eqDiscovery: eq.discovery,
    bias: "off",
    targets: [],
    atr: atrValue,
    ageBars: undefined,
  };
}

/** True when price later traded through a target that existed at the signal. */
function tradedThrough(bars: Bar[], fromIndex: number, side: Side, price: number): boolean {
  for (let i = fromIndex + 1; i < bars.length; i++) {
    if (side === "long" ? bars[i].high >= price : bars[i].low <= price) return true;
  }
  return false;
}

/** Lowest low / highest high after a break bar; the new pool to watch. */
function newExtremeAfter(bars: Bar[], breakTime: string | undefined, side: Side): number | undefined {
  if (!breakTime) return undefined;
  const index = bars.findIndex((bar) => bar.time === breakTime);
  if (index < 0 || index + 1 >= bars.length) return undefined;
  const after = bars.slice(index + 1);
  return side === "long"
    ? after.reduce((low, bar) => Math.min(low, bar.low), after[0].low)
    : after.reduce((high, bar) => Math.max(high, bar.high), after[0].high);
}

/** A single-extreme pool is only a hard signal when the sweep candle shows a wick. */
function extremeHasWick(bars: Bar[], side: Side, time: string | undefined, ratio: number): boolean {
  if (!time) return false;
  const bar = bars.find((item) => item.time === time);
  if (!bar) return false;
  const range = bar.high - bar.low;
  if (!(range > 0)) return false;
  const wick = side === "long" ? Math.min(bar.open, bar.close) - bar.low : bar.high - Math.max(bar.open, bar.close);
  return wick >= ratio * range;
}

export function scanTimeframe(
  bars: Bar[],
  cfg: ScanConfig,
  tf: Timeframe,
  layer: Setup["layer"] = "futures_60m",
  sep = cfg.eqMinSepBars,
  span = cfg.eqMinSpanBars,
): FrameResult {
  const closed = bars.filter((bar) => !bar.anomaly && (!cfg.requireClosedBar || bar.confirm));
  const atrValue = atr(closed, cfg.atrPeriod);
  const price = closed.at(-1)?.close ?? 0;
  const tol = tolerance(atrValue, price, cfg);
  const swings = findSwings(closed, cfg.swingLeft, cfg.swingRight);
  const clustered = [
    ...clusterEquals(swings, "high", tol, cfg, tf, sep, span),
    ...clusterEquals(swings, "low", tol, cfg, tf, sep, span),
  ];
  const eqs: EqualLevel[] = [];
  for (const segments of splitEqualsAtBreaks(clustered, closed)) {
    const active = segments[segments.length - 1];
    if (!active) continue;
    // Daily only keeps real equal levels (2+ touches); a split-era singleton is
    // an intraday pool concept, and its ATR is too large a yardstick.
    if (active.members.length < 2) {
      if (tf === "1d") continue;
    } else {
      const activeSpan = active.members[active.members.length - 1].index - active.members[0].index;
      if (activeSpan < cfg.eqMinSpanBars) continue;
    }
    eqs.push(active);
  }
  // The signal is a SINGLE swing extreme (前低/前高) taken and reclaimed, on
  // any timeframe including daily. Equal levels are just extra members, not a
  // requirement. The daily gate that used to drop single pools is removed:
  // a broken 前低 must be able to re-form as a new single pool and be watched.
  const covered = new Set(eqs.flatMap((eq) => eq.members.map((member) => member.time)));
  const singles: EqualLevel[] = swings
          .filter((swing) => !covered.has(swing.time))
          .map((swing) => ({
            side: swing.side,
            price: swing.price,
            members: [{ time: swing.time, price: swing.price, index: swing.index }],
            toleranceUsed: tol,
            quality: "clear" as const,
            eqTf: tf,
            structureTf: null,
            discovery: "native" as const,
          }));
  const channel = detectChannel(
    closed,
    atrValue,
    cfg.channelLookback,
    cfg.channelMinTouches,
    cfg.channelStdAtrK,
    cfg.channelMinDriftAtr,
  );
  const lastIndex = closed.length - 1;
  const setups: Setup[] = [];

  for (const eq of [...eqs, ...singles]) {
    if (eq.quality !== "clear") continue;
    const newest = eq.members.reduce((max, member) => Math.max(max, member.index), 0);
    const age = lastIndex - newest;
    if (age > cfg.eqMaxAgeBars) continue;
    const evaluated = evaluateEq(closed, eq, atrValue, tol, cfg);
    const setup = shell(eq, atrValue, layer);
    setup.ageBars = age;
    setup.trueBreak = evaluated.trueBreak;
    setup.sweepExtreme = evaluated.sweepExtreme;
    setup.sweepTime = evaluated.sweepTime;
    setup.signalTime = evaluated.signalTime;
    setup.signalOhlc = evaluated.signalOhlc;
    setup.missing = evaluated.missing;
    setup.complete = evaluated.complete && !evaluated.trueBreak;

    // Single-extreme pool: the sweep candle must show a wick to become hard.
    if (eq.members.length < 2 && setup.complete) {
      setup.wickOk = extremeHasWick(closed, setup.side, evaluated.sweepTime, cfg.extremeWickRatio);
      if (!setup.wickOk) setup.capColumn = setup.capColumn ?? "CANDIDATE";
    }

    if (evaluated.trueBreak) {
      setup.complete = false;
      // Point at the liquidity that formed after the pool was taken, so the
      // page watches 9100 rather than the dead 9280 level.
      setup.observation = newExtremeAfter(closed, evaluated.sweepTime, setup.side);
      setups.push(setup);
      continue;
    }

    if (setup.complete && setup.signalTime && setup.signalOhlc && setup.sweepExtreme != null) {
      // The stop is the SIGNAL candle's wick extreme, fixed for the life of the
      // setup (黄总 2026-12-07). It used to sit outside the sweep extreme, which
      // drifted when the sweep and the reclaim were different bars. The smaller
      // timeframe may improve the entry later, but never moves this.
      const signalLevel = setup.side === "long" ? setup.signalOhlc[2] : setup.signalOhlc[1];
      const buffer = Math.max(tol * 0.15, atrValue * 0.05);
      const stop = setup.side === "long" ? signalLevel - buffer : signalLevel + buffer;
      const signalBar = closed.find((bar) => bar.time === setup.signalTime);
      const signalIndex = signalBar ? closed.indexOf(signalBar) : -1;
      // One bar of confirmation on the signal's own timeframe: the next close,
      // if it holds the signal candle's close, IS the entry.
      const follow = judgeFollow(closed, signalIndex, setup.side, setup.signalOhlc[3]);
      const entry =
        follow.kind === "confirmed" && follow.confirmPrice != null
          ? follow.confirmPrice
          : setup.signalOhlc[3];
      setup.entry = entry;
      setup.stop = stop;
      setup.follow = follow;
      if (signalBar && signalIndex >= 0) {
        // Targets may only use structure that already existed at the signal,
        // otherwise the plan is built from swings that formed afterwards.
        const swingsKnown = swings.filter((swing) => swing.index < signalIndex);
        const eqsKnown = eqs.filter((eq) => eq.members.every((member) => member.index < signalIndex));
        const barsToSignal = closed.slice(0, signalIndex + 1);
        setup.targets = buildTargets(
          setup.side,
          entry,
          stop,
          signalBar,
          swingsKnown,
          eqsKnown,
          barsToSignal,
          tol,
          cfg.plannedTargetR,
        );
        setup.targetRealized = setup.targets.some(
          (target) =>
            target.kind === "opposite_liquidity" &&
            tradedThrough(closed, signalIndex, setup.side, target.price),
        );
      } else {
        setup.targets = [];
      }
      setup.invalidateText =
        setup.side === "long"
          ? `${tfLabel(tf)}收盘跌破 ${trimPrice(signalLevel)}`
          : `${tfLabel(tf)}收盘升破 ${trimPrice(signalLevel)}`;
      // Invalidation is judged on the signal's own timeframe; the stop check
      // also sees unclosed bars because a touched stop is already filled.
      const broken = invalidationReason(closed, bars, setup.side, signalLevel, setup.signalTime, stop);
      if (broken) {
        setup.invalidated = true;
        setup.stopHit = broken === "stop";
        setup.complete = false;
      } else if (setup.targetRealized || exhaustedAfter(closed, setup.side, entry, setup.signalTime, atrValue, cfg)) {
        setup.exhausted = true;
      }
      if (channelConflicts(channel, setup.side)) setup.filtered = "channel_no_fade";
    } else if (!evaluated.trueBreak) {
      setup.observation = eq.price;
      const last = closed.at(-1)?.close ?? eq.price;
      const distance = Math.abs(last - eq.price);
      if (distance > cfg.leaveAtr * atrValue) setup.exhausted = true;
    }
    setups.push(setup);
  }

  return { tf, atr: atrValue, tol, swings, eqs, setups, channel, closedCount: closed.length };
}

export { tfLabel, trimPrice };
