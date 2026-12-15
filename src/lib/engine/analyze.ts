import { aSharePriceLimit } from "../ashare";
import type { ScanConfig } from "../config";
import { DEFAULT_CONFIG, LAYER_WEIGHT } from "../config";
import { shanghaiToUtcMs } from "../time";
import type {
  Bar,
  ChartLevels,
  ChartMarker,
  ColumnStatus,
  DirectionBias,
  Instrument,
  LayerName,
  PriceLine,
  ScoreParts,
  Setup,
  Side,
  Timeframe,
} from "../types";
import { applyBias, computeBias, referenceBias } from "./bias";
import { ENTRY_NOTE, findEntry, frameAlias, smallerTimeframe } from "./entry";
import { emptyScoreParts, scoreParts as scorePartsOf, scoreSetup } from "./score";
import { freshestBar, labelFromBar } from "../quote";
import { tfLabel, trimPrice } from "../format";
import { channelConflicts, scanTimeframe, type FrameResult } from "./structure";

export interface AnalyzeInput {
  instrument: Instrument;
  contract: string;
  barsByTf: Partial<Record<Timeframe, Bar[]>>;
  nowMs: number;
  cfg?: ScanConfig;
  /** Timeframes that were requested but failed. */
  missingTfs?: Timeframe[];
}

export interface AnalyzeResult {
  column: ColumnStatus;
  summary: string;
  invalidate: string;
  nextAction: string;
  side: Side | null;
  sideLabel: string;
  layer: string;
  bias: DirectionBias;
  reference: DirectionBias;
  biasLabel: string;
  biasNote: string;
  tags: string[];
  levels: ChartLevels | null;
  primary: Setup | null;
  /** 0-100 quality score shown on the board; see score.ts. */
  score: number;
  /** Component breakdown behind `score`. */
  scoreParts: ScoreParts;
  lastLabel: string;
  warnings: string[];
}

function prepare(bars: Bar[] | undefined, nowMs: number, hours: number): Bar[] | undefined {
  if (!bars) return undefined;
  const byTime = new Map<string, Bar>();
  for (const bar of bars) {
    if (![bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) continue;
    const anomaly = bar.anomaly || shanghaiToUtcMs(bar.time) > nowMs + hours * 3_600_000;
    byTime.set(bar.time, { ...bar, anomaly });
  }
  return [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

function usableClosed(bars: Bar[] | undefined): Bar[] {
  return (bars ?? []).filter((bar) => !bar.anomaly && bar.confirm);
}

function keyPrices(frame: FrameResult | undefined): number[] {
  if (!frame) return [];
  const prices = frame.swings.map((swing) => swing.price);
  for (const level of frame.eqs) {
    if (level.quality === "clear") prices.push(level.price);
  }
  return prices;
}

function near(price: number, keys: number[], distance: number): boolean {
  if (keys.length === 0) return false;
  return keys.some((key) => Math.abs(price - key) <= distance);
}

/**
 * 外汇/指数/原油 uses two layers of the same sweep engine:
 * 1H structure + 15m sweep/signal close, and 15m structure + 5m entry.
 * The 1H and 15m frames are context only — their own native signals are not
 * a third layer. Same direction near the same price is one setup. The caller
 * drops an opposite lower-layer setup when the higher layer already has one.
 */
function yahooLayerSetups(frames: Map<Timeframe, FrameResult>, cfg: ScanConfig): Setup[] {
  const hour = frames.get("60m");
  const m15 = frames.get("15m");
  const m5 = frames.get("5m");
  const all: Setup[] = [];
  if (m15 && hour) {
    const distance = hour.atr * cfg.xtfContextNearAtrK;
    for (const setup of m15.setups) {
      if (!near(setup.eqPrice, keyPrices(hour), distance)) continue;
      if (channelConflicts(hour.channel, setup.side)) continue;
      all.push({ ...setup, layer: "main_1h", structureTf: "60m", eqTf: "15m" });
    }
  }
  if (m5 && m15) {
    const distance = m15.atr * cfg.xtfContextNearAtrK;
    for (const setup of m5.setups) {
      if (!near(setup.eqPrice, keyPrices(m15), distance)) continue;
      if (channelConflicts(m15.channel, setup.side)) continue;
      const tol = Math.max(setup.tolerance, m5.tol, m15.tol);
      const same = all.find((item) => item.side === setup.side && Math.abs(item.eqPrice - setup.eqPrice) <= tol);
      if (same) {
        same.xtfConfirmed = true;
        continue;
      }
      all.push({ ...setup, layer: "fast_15m", structureTf: "15m", eqTf: "5m" });
    }
  }
  return all;
}

/**
 * `1H` (OKX) and `60m` (Sina futures) are the same period under two labels, so
 * a 1d signal can look for its entry on whichever one the feed actually has.
 */
function resolveFrame(
  prepared: Partial<Record<Timeframe, Bar[]>>,
  tf: Timeframe | null,
): { tf: Timeframe; bars: Bar[] } | null {
  if (!tf) return null;
  const direct = prepared[tf];
  if (direct) return { tf, bars: direct };
  const alias = frameAlias(tf);
  const aliased = alias ? prepared[alias] : undefined;
  return alias && aliased ? { tf: alias, bars: aliased } : null;
}

function tradable(setup: Setup): boolean {
  return !setup.filtered && !setup.exhausted && !setup.invalidated && !setup.trueBreak;
}

function isHard(setup: Setup): boolean {
  // A failed one-bar confirmation is neither a hard signal nor an entry: the
  // next close broke the signal candle's close, so it drops to the watch column.
  return setup.complete && tradable(setup) && !setup.capColumn && setup.follow?.kind !== "failed";
}

function rank(setup: Setup): number {
  return LAYER_WEIGHT[setup.layer] * 100 + setup.members.length * 10 - (setup.ageBars ?? 0);
}

function best(setups: Setup[]): Setup | null {
  return setups.reduce<Setup | null>((winner, setup) => {
    if (!winner || rank(setup) > rank(winner)) return setup;
    return winner;
  }, null);
}

function shortTime(time: string): string {
  const match = time.match(/\d{4}-(\d{2})-(\d{2})(?:\s+(\d{2}:\d{2}))?/);
  if (!match) return time;
  return match[3] ? `${match[1]}-${match[2]} ${match[3]}` : `${match[1]}-${match[2]}`;
}

function breakScore(setup: Setup): number {
  return setup.sweepExtreme != null ? Math.abs(setup.eqPrice - setup.sweepExtreme) : 0;
}

/** Higher timeframe first (bigger structure), then the deeper sweep. */
function compareBreaks(a: Setup, b: Setup): number {
  const weight = LAYER_WEIGHT[a.layer] - LAYER_WEIGHT[b.layer];
  return weight !== 0 ? weight : breakScore(a) - breakScore(b);
}

function sideWord(side: Side | null): string {
  if (side === "long") return "多";
  if (side === "short") return "空";
  return "待定";
}

function layerWord(setup: Setup): string {
  if (setup.layer === "xtf") {
    const from = setup.structureTf ? tfLabel(setup.structureTf) : "大级别";
    return `跨周期 ${from}→${tfLabel(setup.eqTf)}`;
  }
  if (setup.layer === "main_1h") return setup.eqTf === "15m" ? "主层 · 1小时 / 15分钟" : "主层 · 1小时";
  if (setup.layer === "futures_60m") return setup.eqTf === "15m" ? "期货 · 60分钟 / 15分钟" : "期货 · 60分钟";
  if (setup.layer === "futures_daily") return "期货 · 日线";
  if (setup.layer === "fast_15m") return setup.eqTf === "5m" ? "快层 · 15分钟 / 5分钟" : "快层 · 15分钟";
  return "快层 · 5分钟";
}

function biasWord(direction: DirectionBias["direction"]): string {
  if (direction === "bull") return "多头";
  if (direction === "bear") return "空头";
  if (direction === "neutral") return "中性";
  if (direction === "unknown") return "不明";
  return "关闭";
}

function newestSwingAge(frame: FrameResult | undefined): number | null {
  if (!frame || frame.swings.length === 0) return null;
  const last = frame.swings.reduce((max, swing) => Math.max(max, swing.index), 0);
  return frame.closedCount - 1 - last;
}

function levelsFor(setup: Setup | null, column: ColumnStatus): ChartLevels | null {
  if (!setup) return null;
  const long = setup.side === "long";
  const position = long ? "belowBar" : "aboveBar";
  const markers: ChartMarker[] = setup.members.slice(0, 4).map((member) => ({
    time: member.time,
    position,
    text: long ? "等低" : "等高",
    kind: "eq",
  }));
  const lines: PriceLine[] = [];
  // A hard signal is still a signal: without markers the chart shows only the
  // equal level and there is no way to tell which bars swept and triggered.
  const fired = setup.signalTime != null && !setup.invalidated;
  if (fired) {
    const marked = new Set(markers.map((marker) => marker.time));
    // The sweep candle is often the signal candle itself (sweep, then close
    // back inside). One marker carrying both labels beats two stacked dots.
    if (setup.sweepTime && setup.sweepTime === setup.signalTime) {
      markers.push({ time: setup.sweepTime, position, text: "清扫·信号", kind: "signal" });
      marked.add(setup.sweepTime);
    } else {
      if (setup.sweepTime && !marked.has(setup.sweepTime)) {
        markers.push({ time: setup.sweepTime, position, text: "清扫", kind: "sweep" });
        marked.add(setup.sweepTime);
      }
      if (setup.signalTime && !marked.has(setup.signalTime)) {
        markers.push({ time: setup.signalTime, position, text: "信号", kind: "signal" });
      }
    }
    lines.push({
      price: setup.eqPrice,
      title: `${long ? "等低" : "等高"} ${trimPrice(setup.eqPrice)}`,
      kind: "eq",
    });
  }
  // Trade levels (entry/stop/target) belong to the ENTRY board, after
  // follow-through is confirmed and a small-timeframe entry exists.
  if (column === "ENTRY" && setup.entry != null && setup.stop != null && !setup.invalidated) {
    if (!fired) {
      lines.push({
        price: setup.eqPrice,
        title: `${long ? "等低" : "等高"} ${trimPrice(setup.eqPrice)}`,
        kind: "eq",
      });
    }
    lines.push({ price: setup.entry, title: `入场 ${trimPrice(setup.entry)}`, kind: "entry" });
    lines.push({ price: setup.stop, title: `止损 ${trimPrice(setup.stop)}`, kind: "stop" });
    for (const target of setup.targets) {
      lines.push({
        price: target.price,
        title: `${target.kind === "planned" ? "计划目标" : "目标"} ${trimPrice(target.price)}`,
        kind: "target",
        planned: target.kind === "planned",
      });
    }
    // The fill candle is its own marker: with a 15m refinement it lives on the
    // 15m chart, not on the 1H/60m chart that owns the signal.
    if (setup.entryTime && setup.entryTime !== setup.signalTime) {
      markers.push({
        time: setup.entryTime,
        position,
        text: setup.entryKind ? `入场 ${setup.entryKind}` : "入场",
        kind: "entry",
      });
    }
    return { lines, markers, sourceTf: setup.eqTf, entryTf: setup.entryTf };
  }
  if (!fired) {
    const watch = setup.observation ?? setup.eqPrice;
    lines.push({
      price: watch,
      title: `观察 ${trimPrice(watch)}`,
      kind: "observation",
    });
  }
  return { lines, markers, sourceTf: setup.eqTf };
}

function summaryFor(
  column: ColumnStatus,
  setup: Setup | null,
  singleSwing: boolean,
  newExtreme: { price: number; time: string } | null = null,
): string {
  if (column === "NO_DATA") return "这次没有拉到可用的日线或 60 分钟 K 线";
  if (!setup) {
    return singleSwing ? "近端只有单个摆动，等高或等低还没成双" : "近端没有清晰的双等点";
  }
  const eqName = setup.side === "long" ? "等低" : "等高";
  const members = setup.members
    .slice(-3)
    .map((member) => `${trimPrice(member.price)}（${shortTime(member.time)}）`)
    .join("、");
  if (
    (column === "HARD_SIGNAL" || column === "ENTRY") &&
    setup.signalOhlc &&
    setup.sweepExtreme != null &&
    setup.signalTime
  ) {
    const confirmed = setup.xtfConfirmed ? "，更大周期对照也对得上" : "";
    const follow = setup.follow ? `。${setup.follow.note}` : "";
    const entry =
      column === "ENTRY" && setup.entry != null
        ? `，入场 ${trimPrice(setup.entry)}${setup.entryKind && setup.entryTf ? `（${tfLabel(setup.entryTf)}取点）` : "（确认K收盘）"}`
        : "";
    return `${eqName} ${members}。${shortTime(setup.signalTime)} ${tfLabel(setup.eqTf)}信号K 刺至 ${trimPrice(setup.sweepExtreme)} 后收 ${trimPrice(setup.signalOhlc[3])}${confirmed}${follow}${entry}`;
  }
  if (setup.trueBreak && setup.sweepExtreme != null) {
    const base = `${eqName} ${trimPrice(setup.eqPrice)} 被刺到 ${trimPrice(setup.sweepExtreme)}，深度更像真破位`;
    if (!newExtreme) return base;
    const when = setup.sweepTime ? shortTime(setup.sweepTime) : "";
    const direction = setup.side === "long" ? "新低" : "新高";
    return `${base}（${when}）；之后${direction} ${trimPrice(newExtreme.price)}（${shortTime(newExtreme.time)}）一带，等第二个触点或清扫后再看`;
  }
  if (setup.targetRealized) {
    return `${eqName} ${trimPrice(setup.eqPrice)} 的对侧流动性已经兑现，这一段算走完，等重标`;
  }
  if (setup.filtered === "channel_no_fade") return `${eqName} ${trimPrice(setup.eqPrice)} 落在通道里，这个假突破模型不反做`;
  if (setup.filtered === "bias_counter") return `${eqName} ${trimPrice(setup.eqPrice)} 还在，但和日线方向相反，先观察`;
  if (setup.exhausted) return `${eqName} ${trimPrice(setup.eqPrice)} 这一段已经走开，需要重标`;
  if (setup.invalidated) {
    if (setup.stopHit) {
      const stopText = setup.stop != null ? ` ${trimPrice(setup.stop)}` : "";
      return `${eqName}之后已经打到止损${stopText}，信号作废`;
    }
    return `${eqName}之后收盘已经打掉清扫极值，结构作废`;
  }
  if (setup.follow?.kind === "failed") {
    const level = setup.signalOhlc?.[3];
    return `${eqName} ${trimPrice(setup.eqPrice)} 的信号 K 收 ${trimPrice(level ?? setup.eqPrice)}，下一根收盘没守住，不算确认，回到观察`;
  }
  if (setup.missing === "signal" && setup.sweepExtreme != null) {
    return `${eqName} ${trimPrice(setup.eqPrice)} 已刺到 ${trimPrice(setup.sweepExtreme)}，还差收盘信号 K`;
  }
  if (setup.missing === "sweep") return `${eqName} ${members || trimPrice(setup.eqPrice)} 已成形，还没清扫`;
  if (setup.wickOk === false && setup.capColumn) {
    const wickSide = eqName === "等低" ? "下" : "上";
    return `单点池 ${trimPrice(setup.eqPrice)} 已经被清扫并收回，但极值 K 没有明显${wickSide}影线，先放候选`;
  }
  if (setup.capColumn) return `${eqName} ${trimPrice(setup.eqPrice)} 结构在，日线方向不够明确，先不升硬信号`;
  return singleSwing ? "近端只有单个摆动，等高或等低还没成双" : "近端没有清晰的双等点";
}

function nextFor(column: ColumnStatus, instrument: Instrument): string {
  if (column === "ENTRY") {
    if (instrument.kind === "a_share") {
      const board = instrument.board ?? "主板";
      return `按入场价执行；T+1 当日不能平，${board}涨跌停 ${aSharePriceLimit(board)}% 可能让止损失效`;
    }
    if (instrument.kind === "yahoo") {
      return "按入场价执行；5 分钟只优化成交。收盘破信号 K 极值就作废，盘中打到止损同样作废";
    }
    return "按入场价执行；收盘破信号 K 极值就作废，盘中打到止损同样作废";
  }
  if (column === "HARD_SIGNAL") {
    if (instrument.kind === "a_share") {
      const board = instrument.board ?? "主板";
      return `等下一根收盘确认；T+1 当日不能平，${board}涨跌停 ${aSharePriceLimit(board)}% 可能让止损失效`;
    }
    if (instrument.kind === "yahoo") return "等下一根收盘确认；入场看 5 分钟。收盘破信号 K 极值就作废";
    return instrument.kind === "futures"
      ? "等下一根收盘确认；夜盘用 15 分钟和 5 分钟跟踪"
      : "等下一根收盘确认；收盘破信号 K 极值就作废";
  }
  if (column === "CANDIDATE") return "优先等清扫和收盘信号 K，未收盘不算";
  if (column === "WATCH") return "等结构重新坐实，或价格靠近等点";
  if (column === "NO_DATA") return "检查行情源后再扫";
  return "有新的双等点再看";
}

export function analyzeInstrument(input: AnalyzeInput): AnalyzeResult {
  const cfg = input.cfg ?? DEFAULT_CONFIG;
  const yahoo = input.instrument.kind === "yahoo";
  const hourly: Timeframe = input.instrument.kind === "okx_swap" ? "1H" : "60m";
  const prepared: Partial<Record<Timeframe, Bar[]>> = {};
  const closedByTf: Partial<Record<Timeframe, Bar[]>> = {};
  for (const tf of ["1d", "4H", "1H", "60m", "15m", "5m"] as Timeframe[]) {
    const bars = prepare(input.barsByTf[tf], input.nowMs, cfg.anomalyFutureHours);
    if (bars) {
      prepared[tf] = bars;
      closedByTf[tf] = usableClosed(bars);
    }
  }

  const warnings = [...(input.missingTfs ?? []).map((tf) => `${tfLabel(tf)}没拉到`)];
  const dailyClosed = closedByTf["1d"] ?? [];
  const reference = referenceBias(dailyClosed, cfg, input.contract);
  const bias = computeBias(dailyClosed, cfg, input.contract);

  const dataOk = yahoo
    ? (closedByTf["60m"]?.length ?? 0) >= 20 || (closedByTf["15m"]?.length ?? 0) >= 20
    : (closedByTf[hourly]?.length ?? 0) >= 20 || dailyClosed.length >= 20;
  if (!dataOk) {
    return {
      column: "NO_DATA",
      summary: yahoo
        ? "这次没有拉到可用的 1 小时或 15 分钟 K 线，不编造价格"
        : "这次没有拉到可用的日线或 60 分钟 K 线，不编造价格",
      invalidate: "—",
      nextAction: "等行情恢复后再扫",
      side: null,
      sideLabel: "—",
      layer: "—",
      bias,
      reference,
      biasLabel: "方向过滤关",
      biasNote: "没有日线，方向备查也空着",
      tags: ["no_data"],
      levels: null,
      primary: null,
      score: 0,
      scoreParts: emptyScoreParts(),
      lastLabel: "—",
      warnings,
    };
  }

  const frames = new Map<Timeframe, FrameResult>();
  const scan = (tf: Timeframe, layer: LayerName) => {
    const bars = prepared[tf];
    if (!bars) return;
    if ((closedByTf[tf]?.length ?? 0) < cfg.swingLeft + cfg.swingRight + 8) return;
    frames.set(tf, scanTimeframe(bars, cfg, tf, layer));
  };
  if (!yahoo) scan("1d", "futures_daily");
  scan(hourly, input.instrument.kind === "okx_swap" || yahoo ? "main_1h" : "futures_60m");
  if (!yahoo) scan("4H", "xtf");
  scan("15m", "fast_15m");
  scan("5m", "fast_5m");

  const hourlyFrame = frames.get(hourly);
  const m15 = frames.get("15m");
  let all: Setup[] = [];

  if (yahoo) {
    all = yahooLayerSetups(frames, cfg);
  } else {
    for (const [tf, frame] of frames) {
      if (tf === "4H") continue;
      for (const setup of frame.setups) {
        let layer = setup.layer;
        let structureTf = setup.structureTf ?? null;
        if (tf === "15m") {
          const distance = (hourlyFrame?.atr ?? 0) * cfg.xtfContextNearAtrK;
          if (near(setup.eqPrice, keyPrices(hourlyFrame), distance)) {
            layer = input.instrument.kind === "okx_swap" ? "main_1h" : "futures_60m";
            structureTf = hourly;
          } else {
            layer = "fast_15m";
          }
        }
        if (tf === "5m") {
          const distance = (m15?.atr ?? 0) * cfg.xtfContextNearAtrK;
          if (!near(setup.eqPrice, keyPrices(m15), distance)) continue;
          layer = "fast_15m";
          structureTf = "15m";
        }
        all.push({ ...setup, layer, structureTf });
      }
    }
  }

  if (cfg.xtfEnabled && !yahoo) {
    const pairs: { S: Timeframe; E: Timeframe }[] = [
      { S: hourly, E: "5m" },
      { S: "1d", E: hourly },
    ];
    if (input.instrument.kind === "okx_swap") pairs.push({ S: "4H", E: "15m" });
    for (const pair of pairs) {
      const frameS = frames.get(pair.S);
      const frameE = frames.get(pair.E);
      if (!frameS || !frameE) continue;
      const distance = frameS.atr * cfg.xtfContextNearAtrK;
      for (const setup of frameE.setups) {
        if (!near(setup.eqPrice, keyPrices(frameS), distance)) continue;
        if (channelConflicts(frameS.channel, setup.side)) continue;
        const tol = Math.max(setup.tolerance, frameE.tol);
        const native = all.find(
          (item) =>
            item.side === setup.side &&
            Math.abs(item.eqPrice - setup.eqPrice) <= tol &&
            item.layer !== "xtf",
        );
        if (native) {
          native.xtfConfirmed = true;
          continue;
        }
        const xtfSetup: Setup = {
          ...setup,
          layer: "xtf",
          eqDiscovery: "xtf_map",
          structureTf: pair.S,
          eqTf: pair.E,
          xtfConfirmed: false,
          capColumn: cfg.xtfAllowHard ? setup.capColumn ?? null : "CANDIDATE",
        };
        all.push(xtfSetup);
      }
    }
  }

  if (bias.applied) {
    all = all.map((setup) => {
      if (!setup.complete && !setup.missing) return { ...setup, bias: bias.direction };
      const next = applyBias(setup, bias, cfg.biasNeutralPolicy);
      if (!setup.complete && next.capColumn && next.filtered !== "bias_counter") {
        return { ...setup, bias: bias.direction, capColumn: null };
      }
      return next;
    });
  } else {
    all = all.map((setup) => ({ ...setup, bias: "off" as const }));
  }

  all.sort((a, b) => rank(b) - rank(a));
  const kept: Setup[] = [];
  for (const setup of all) {
    const blocked = kept.find(
      (item) =>
        isHard(item) &&
        item.side !== setup.side &&
        LAYER_WEIGHT[item.layer] > LAYER_WEIGHT[setup.layer] &&
        (setup.complete || setup.missing),
    );
    if (blocked && (setup.layer === "fast_15m" || setup.layer === "fast_5m" || setup.layer === "xtf" || setup.layer === "futures_60m" || setup.layer === "main_1h")) {
      if (LAYER_WEIGHT[blocked.layer] > LAYER_WEIGHT[setup.layer]) continue;
    }
    if (
      yahoo &&
      setup.layer === "fast_15m" &&
      kept.some(
        (item) =>
          item.layer === "main_1h" &&
          item.side !== setup.side &&
          (item.complete || item.missing === "sweep" || item.missing === "signal"),
      )
    ) {
      continue;
    }
    if (
      setup.complete &&
      (setup.layer === "fast_15m" || setup.layer === "fast_5m" || setup.layer === "xtf") &&
      hourlyFrame &&
      channelConflicts(hourlyFrame.channel, setup.side)
    ) {
      continue;
    }
    kept.push(setup);
  }

  const hard = kept.filter(isHard);
  const capped = kept.filter((setup) => setup.complete && tradable(setup) && setup.capColumn);
  const counter = kept.filter((setup) => setup.filtered === "bias_counter" && !setup.trueBreak);
  const candidates = kept.filter(
    (setup) =>
      !setup.complete &&
      !setup.trueBreak &&
      !setup.exhausted &&
      !setup.invalidated &&
      !setup.filtered &&
      (setup.missing === "sweep" || setup.missing === "signal"),
  );
  const breaks = kept.filter((setup) => setup.trueBreak);
  // A signal whose next close broke the signal close: not hard, not an entry,
  // and it outranks a distant candidate because it is the freshest event.
  const failed = kept.filter((setup) => setup.follow?.kind === "failed");
  const faded = kept.filter(
    (setup) => setup.exhausted || setup.invalidated || setup.filtered === "channel_no_fade",
  );

  let column: ColumnStatus = "NO_STRUCTURE";
  let primary: Setup | null = null;
  // One bar of confirmation (黄总 2026-12-07): a hard setup whose next closed
  // bar held the signal candle's wick extreme is live and has an entry price,
  // so it graduates to the entry board. Everything still waiting for that bar
  // stays on the hard board.
  const entry = hard.filter((setup) => setup.follow?.kind === "confirmed");
  const hardOnly = hard.filter((setup) => setup.follow?.kind !== "confirmed");
  if (entry.length > 0) {
    column = "ENTRY";
    primary = best(entry);
  } else if (hardOnly.length > 0) {
    column = "HARD_SIGNAL";
    primary = best(hardOnly);
  } else if (failed.length > 0) {
    column = "WATCH";
    primary = best(failed);
  } else if (capped.length > 0) {
    const asCandidate = capped.filter((setup) => setup.capColumn === "CANDIDATE");
    column = asCandidate.length > 0 ? "CANDIDATE" : "WATCH";
    primary = best(asCandidate.length > 0 ? asCandidate : capped);
  } else if (counter.length > 0) {
    column = "WATCH";
    primary = best(counter);
  } else if (candidates.length > 0) {
    const nearEnough = candidates.filter((setup) => {
      if (setup.missing !== "sweep") return true;
      const last = closedByTf[setup.eqTf]?.at(-1)?.close;
      if (last == null || setup.atr <= 0) return true;
      return Math.abs(last - setup.eqPrice) <= cfg.candidateMaxAtr * setup.atr;
    });
    if (nearEnough.length > 0) {
      column = "CANDIDATE";
      primary = best(nearEnough);
    } else {
      column = "WATCH";
      primary = best(candidates);
    }
  } else if (breaks.length > 0) {
    // ICT: the deepest taken pool is the structural event that matters. Pick
    // the deepest break (normalised by ATR) so a major 11-18 sweep outranks a
    // minor intraday break.
    column = "NO_STRUCTURE";
    primary = breaks.reduce((winner, setup) => (compareBreaks(setup, winner) > 0 ? setup : winner), breaks[0]);
  } else if (faded.length > 0) {
    column = "WATCH";
    primary = best(faded);
  } else {
    const swingFrame = hourlyFrame ?? frames.get("1d");
    const age = newestSwingAge(swingFrame);
    if (age != null && age <= cfg.eqMaxAgeBars) {
      column = "WATCH";
      primary = null;
    }
  }

  // The entry already exists: it is the confirming bar's close. The smaller
  // timeframe only refines the FILL inside that window (C > B > A), and only
  // when it does not pay up over the confirmation close. The stop never moves.
  let entryPoint: ReturnType<typeof findEntry> = null;
  if (column === "ENTRY" && primary?.signalOhlc && primary.signalTime && primary.stop != null) {
    const confirmTime = primary.follow?.confirmTime ?? primary.signalTime;
    const confirmPrice = primary.follow?.confirmPrice ?? primary.signalOhlc[3];
    // Step down from the structure that produced the signal, not from the
    // timeframe the equal level happened to print on: a 15m signal whose
    // equal level sits on 5m still looks for its fill on 5m.
    const stepTf: Timeframe | null =
      yahoo && primary.eqTf === "15m" ? "5m" : smallerTimeframe(primary.structureTf ?? primary.eqTf);
    const frame = resolveFrame(prepared, stepTf);
    const found = frame
      ? findEntry(
          frame.bars,
          frame.tf,
          primary.side,
          primary.signalOhlc,
          primary.signalTime,
          confirmTime,
          primary.stop,
        )
      : null;
    const better =
      found != null &&
      (primary.side === "long" ? found.price <= confirmPrice : found.price >= confirmPrice);
    if (better) entryPoint = found;
    primary = {
      ...primary,
      entry: entryPoint?.price ?? confirmPrice,
      entryKind: entryPoint?.kind,
      entryTf: entryPoint?.tf,
      entryTime: entryPoint?.time ?? confirmTime,
    };
  }

  const singleSwing = column === "WATCH" && !primary;
  const lastBar = freshestBar(prepared);
  const lastLabel = lastBar ? labelFromBar(lastBar, new Date(input.nowMs)) : "—";

  // ICT: after a level is taken, name the new extreme so the page points at
  // the liquidity that actually formed after the break.
  let newExtreme: { price: number; time: string } | null = null;
  if (primary?.trueBreak && primary.sweepTime) {
    const frameBars = closedByTf[primary.eqTf] ?? [];
    const breakIndex = frameBars.findIndex((bar) => bar.time === primary.sweepTime);
    if (breakIndex >= 0 && breakIndex + 1 < frameBars.length) {
      const after = frameBars.slice(breakIndex + 1);
      const pick =
        primary.side === "long"
          ? after.reduce((low, bar) => (bar.low < low.low ? bar : low), after[0])
          : after.reduce((high, bar) => (bar.high > high.high ? bar : high), after[0]);
      newExtreme = { price: primary.side === "long" ? pick.low : pick.high, time: pick.time };
    }
  }

  const tags: string[] = [];
  if (column === "ENTRY") {
    tags.push(
      primary?.entryKind
        ? `${primary.entryKind} · ${ENTRY_NOTE[primary.entryKind]}`
        : "按确认K收盘入场",
    );
    if (primary?.follow) tags.push(primary.follow.note);
  }
  if (column === "HARD_SIGNAL" && primary?.follow) tags.push(primary.follow.note);
  if (primary?.follow?.kind === "failed") tags.push("确认失败 · 回观察");
  if (!cfg.biasFilterEnabled) tags.push("方向过滤关");
  if (primary?.xtfConfirmed) tags.push("跨周期对照");
  if (primary?.eqDiscovery === "xtf_map") tags.push("跨周期等点");
  if (primary?.filtered === "bias_counter") tags.push("方向相反");
  if (input.instrument.priority === "conditional") tags.push("有条件");
  if (input.instrument.priority === "user_override") tags.push("黄总要求扫");
  if (input.instrument.kind === "a_share") {
    const board = input.instrument.board ?? "主板";
    tags.push(`${board} · ${aSharePriceLimit(board)}% 涨跌停`, "T+1 不能当日平");
  }

  const biasLabel = cfg.biasFilterEnabled ? `方向过滤 · ${biasWord(bias.direction)}` : "方向过滤关";
  let biasNote = "方向过滤关，不参与分栏。";
  if (reference.direction === "unknown") {
    biasNote += reference.reason === "insufficient_daily_bars" ? "日线根数不够，备查算不出。" : "备查算不出。";
  } else if (reference.emaLast != null && reference.closeLast != null) {
    biasNote += `备查 EMA${cfg.emaPeriod} ${trimPrice(reference.emaLast)}，收盘 ${trimPrice(reference.closeLast)}，判定 ${biasWord(reference.direction)}（${reference.mode}，截至 ${reference.asOfBar ?? "—"}）。`;
  } else {
    biasNote += "没有足够日线做备查。";
  }
  if (cfg.biasFilterEnabled) {
    biasNote = `方向过滤开，当前 ${biasWord(bias.direction)}。`;
    if (bias.reason) biasNote += bias.reason;
  }

  return {
    column,
    summary: summaryFor(column, primary, singleSwing, newExtreme),
    invalidate:
      primary?.invalidateText && (column === "HARD_SIGNAL" || column === "ENTRY")
        ? primary.invalidateText
        : column === "HARD_SIGNAL" || column === "ENTRY"
          ? "—"
          : "还不是硬信号，没有作废位",
    nextAction: nextFor(column, input.instrument),
    side: primary?.side ?? null,
    sideLabel: sideWord(primary?.side ?? null),
    layer: primary ? layerWord(primary) : "—",
    bias,
    reference,
    biasLabel,
    biasNote,
    tags,
    levels: levelsFor(primary, column),
    primary,
    score: primary ? scoreSetup(primary, cfg) : 0,
    scoreParts: primary ? scorePartsOf(primary, cfg) : emptyScoreParts(),
    lastLabel,
    warnings,
  };
}

export function candleOf(bars: Bar[] | undefined): { time: string; open: number; high: number; low: number; close: number }[] {
  return (bars ?? [])
    .filter((bar) => !bar.anomaly && [bar.open, bar.high, bar.low, bar.close].every(Number.isFinite))
    .map((bar) => ({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close }));
}
