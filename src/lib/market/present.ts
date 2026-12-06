import { DEFAULT_CONFIG } from "../config";
import { analyzeInstrument, type AnalyzeResult } from "../engine/analyze";
import { COLUMN_LABEL, VENUE_LABEL } from "../format";
import { marketGroupOf } from "../markets";
import { labelFromHq, labelFromTicker, type TickQuote } from "../quote";
import { formatShanghai } from "../time";
import type {
  AShareBoard,
  BoardSnapshot,
  Candle,
  ChartLevels,
  ColumnStatus,
  Instrument,
  MarketGroup,
  WorkbenchRow,
} from "../types";
import { DOCUMENTED_LEVELS, documentedStillValid } from "../documented";
import { snapshotRow } from "../snapshot";
import { contractBelongs, findInstrument, WATCHLIST } from "../watchlist";
import { candidateCodes, contractFromQuotes, fetchAShareHq, fetchBars, fetchHq, fetchOkxTickers } from "./feed";
import type { HqQuote } from "./parse";

const COLUMN_RANK: Record<ColumnStatus, number> = {
  HARD_SIGNAL: 0,
  CANDIDATE: 1,
  WATCH: 2,
  NO_STRUCTURE: 3,
  NO_DATA: 4,
};

export function analysisToRow(
  instrument: Instrument,
  contract: string,
  quality: "main" | "degraded",
  analysis: AnalyzeResult,
  sourceNote: string,
): WorkbenchRow {
  return {
    id: instrument.id,
    symbol: instrument.name,
    contract,
    venue: instrument.venue,
    column: analysis.column,
    layer: analysis.layer,
    sideLabel: analysis.sideLabel,
    side: analysis.side,
    summary: analysis.summary,
    invalidate: analysis.invalidate,
    nextAction: analysis.nextAction,
    lastLabel: analysis.lastLabel,
    marketGroup: marketGroupOf(instrument),
    board: instrument.board,
    tags: [
      ...analysis.tags,
      ...(quality === "degraded" ? ["连续合约"] : []),
      ...(analysis.warnings.length > 0 ? ["部分周期缺失"] : []),
    ],
    priority: instrument.priority,
    relatedGroup: instrument.relatedGroup,
    contractQuality: quality,
    biasLabel: analysis.biasLabel,
    biasNote: analysis.biasNote,
    sourceNote,
    error: analysis.warnings.length > 0 ? analysis.warnings.join("，") : undefined,
  };
}

function applyLiveQuote(
  row: WorkbenchRow,
  instrument: Instrument,
  contract: string,
  quotes: HqQuote[],
  aShareQuotes: HqQuote[],
  tickers: Map<string, TickQuote>,
  now: Date,
): boolean {
  if (instrument.kind === "okx_swap") {
    const tick = tickers.get(instrument.okxInstId ?? "");
    const labeled = tick ? labelFromTicker(tick, now) : null;
    if (!labeled) return false;
    row.lastLabel = labeled.label;
    row.quoteAtMs = labeled.atMs;
    return true;
  }
  if (instrument.kind === "a_share") {
    const quote = aShareQuotes.find((item) => item.code === contract && !item.empty);
    const labeled = quote ? labelFromHq(quote, now) : null;
    if (!labeled) return false;
    row.lastLabel = labeled.label;
    row.quoteAtMs = labeled.atMs;
    return true;
  }
  const quote = quotes.find((item) => item.code === contract && !item.empty);
  const labeled = quote ? labelFromHq(quote, now) : null;
  if (!labeled) return false;
  row.lastLabel = labeled.label;
  row.quoteAtMs = labeled.atMs;
  return true;
}

async function scanOne(
  instrument: Instrument,
  now: Date,
  resolved: { code: string; quality: "main" | "degraded"; note: string },
  quotes: HqQuote[],
  aShareQuotes: HqQuote[],
  tickers: Map<string, TickQuote>,
): Promise<{ row: WorkbenchRow; score: number }> {
  const feed = await fetchBars(instrument, resolved.code, now);
  const analysis = analyzeInstrument({
    instrument,
    contract: resolved.code,
    barsByTf: feed.barsByTf,
    nowMs: now.getTime(),
    missingTfs: feed.missing,
  });
  const source = [resolved.note, ...feed.notes].join(" ");
  const row = analysisToRow(instrument, resolved.code, resolved.quality, analysis, source);
  const quoted = applyLiveQuote(row, instrument, resolved.code, quotes, aShareQuotes, tickers, now);
  if (instrument.kind === "a_share" && !quoted) {
    row.column = "NO_DATA";
    row.side = null;
    row.sideLabel = "—";
    row.summary = "A 股没有拿到有效报价，不把旧 K 线当成这次的实时信号";
    row.lastLabel = "—";
    row.quoteAtMs = undefined;
    row.nextAction = "等报价恢复后再扫";
    row.invalidate = "—";
    row.tags = [...row.tags, "无实时报价"];
    row.error = "A 股实时报价为空";
  }
  return { row, score: analysis.score };
}

function downgradeTech(items: { row: WorkbenchRow; score: number }[]): void {
  const hard = items
    .filter((item) => item.row.relatedGroup === "us_tech" && item.row.column === "HARD_SIGNAL")
    .sort((a, b) => b.score - a.score);
  if (hard.length <= DEFAULT_CONFIG.usTechMaxHard) return;
  const keeper = hard[0];
  for (const extra of hard.slice(1)) {
    extra.row.column = "WATCH";
    extra.row.summary = `和 ${keeper.row.symbol} 同向。科技股硬信号只留一只，这只降为待观察。${extra.row.summary}`;
    extra.row.tags = [...extra.row.tags, "相关降权"];
    extra.row.nextAction = "等领头的那只走完，或自己走出独立结构";
  }
}

export async function runScan(now = new Date(), ids?: string[], universe: Instrument[] = WATCHLIST): Promise<BoardSnapshot> {
  const deadline = now.getTime() + 50_000;
  const errors: string[] = [];
  const pool = universe.length > 0 ? universe : WATCHLIST;
  const selected = ids ? pool.filter((item) => ids.includes(item.id)) : pool.slice();
  const codeMap = new Map<string, string[]>();
  const allCodes: string[] = [];
  for (const instrument of selected) {
    const codes = candidateCodes(instrument, now);
    codeMap.set(instrument.id, codes);
    if (instrument.kind === "futures") allCodes.push(...codes);
  }
  let tickers = new Map<string, TickQuote>();
  const okxIds = selected.flatMap((item) => (item.okxInstId ? [item.okxInstId] : []));
  if (okxIds.length > 0) {
    try {
      tickers = await fetchOkxTickers(okxIds);
    } catch (error) {
      const message = error instanceof Error ? error.message : "OKX 报价失败";
      errors.push(`OKX 最新价没有拉到（${message}），报价改用最近一根 K 线`);
    }
  }
  let quotes: Awaited<ReturnType<typeof fetchHq>> = [];
  try {
    quotes = await fetchHq([...new Set(allCodes)]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "主力列表失败";
    errors.push(`主力列表没有拉到（${message}），期货沿用快照合约`);
  }
  let aShareQuotes: Awaited<ReturnType<typeof fetchAShareHq>> = [];
  const aShareCodes = selected.filter((item) => item.kind === "a_share").map((item) => item.snapshotContract);
  if (aShareCodes.length > 0) {
    try {
      aShareQuotes = await fetchAShareHq([...new Set(aShareCodes)]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "A 股报价失败";
      errors.push(`A 股最新价没有拉到（${message}），这批 A 股标 NO_DATA 而不是用旧 K 线补价`);
    }
  }
  const resolvedFor = (instrument: Instrument) => {
    if (quotes.length === 0 && instrument.kind === "futures") {
      return {
        code: instrument.snapshotContract,
        quality: instrument.contractQuality,
        note: "主力列表没返回，沿用快照合约",
      };
    }
    return contractFromQuotes(instrument, quotes, codeMap.get(instrument.id) ?? []);
  };
  const ordered = selected.slice().sort((a, b) => {
    const left = snapshotRow(a.id)?.column ?? "NO_DATA";
    const right = snapshotRow(b.id)?.column ?? "NO_DATA";
    return COLUMN_RANK[left] - COLUMN_RANK[right];
  });
  const items: { row: WorkbenchRow; score: number }[] = [];
  const queue = ordered.slice();
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length > 0) {
      const instrument = queue.shift();
      if (!instrument) return;
      if (Date.now() > deadline) {
        errors.push(`${instrument.name} 这次没扫到（时间不够）`);
        const seed = snapshotRow(instrument.id);
        items.push({
          row: {
            id: instrument.id,
            symbol: instrument.name,
            contract: seed?.contract ?? instrument.snapshotContract,
            venue: instrument.venue,
            column: "NO_DATA",
            layer: "—",
            sideLabel: "—",
            side: null,
            summary: "这次扫描时间不够，没有新的 K 线，不沿用旧价格当本次收盘",
            invalidate: "—",
            nextAction: "再扫一次",
            lastLabel: "—",
            tags: ["缺数据"],
            priority: instrument.priority,
            relatedGroup: instrument.relatedGroup,
            contractQuality: instrument.contractQuality,
            biasLabel: "—",
            biasNote: "",
            sourceNote: "",
            error: "扫描超时",
          },
          score: 0,
        });
        continue;
      }
      try {
        items.push(await scanOne(instrument, now, resolvedFor(instrument), quotes, aShareQuotes, tickers));
      } catch (error) {
        const message = error instanceof Error ? error.message : "扫描失败";
        errors.push(`${instrument.name}：${message}`);
        items.push({
          row: {
            id: instrument.id,
            symbol: instrument.name,
            contract: instrument.snapshotContract,
            venue: instrument.venue,
            column: "NO_DATA",
            layer: "—",
            sideLabel: "—",
            side: null,
            summary: "行情请求失败，没有编造价格",
            invalidate: "—",
            nextAction: "稍后再扫",
            lastLabel: "—",
            tags: ["缺数据"],
            priority: instrument.priority,
            relatedGroup: instrument.relatedGroup,
            contractQuality: instrument.contractQuality,
            biasLabel: "—",
            biasNote: "",
            sourceNote: message,
            error: message,
          },
          score: 0,
        });
      }
    }
  });
  await Promise.all(workers);
  downgradeTech(items);
  const order = new Map(pool.map((item, index) => [item.id, index]));
  items.sort((a, b) => COLUMN_RANK[a.row.column] - COLUMN_RANK[b.row.column] || (order.get(a.row.id) ?? 0) - (order.get(b.row.id) ?? 0));
  return {
    origin: "live",
    scannedAt: formatShanghai(now, false),
    title: "刚刚的公开行情",
    cutoffNote: ids
      ? "这次只拉取开市或仍在报价的品种。未开市的国内期货沿用上一次结果，不编新价格。信号仍只用已收盘 K。"
      : "实时拉取。国内期货按夜盘时段，A 股按 09:30–11:30 / 13:00–15:00，加密货币全天，贵金属和美股永续看 OKX 是否还在报价。信号只用已收盘 K。",
    rows: items.map((item) => item.row),
    errors,
  };
}

export interface InstrumentPageData {
  id: string;
  symbol: string;
  contract: string;
  marketGroup: MarketGroup;
  board?: AShareBoard;
  venueLabel: string;
  priorityNote: string;
  snapshot: WorkbenchRow;
  live: {
    column: ColumnStatus;
    columnLabel: string;
    summary: string;
    invalidate: string;
    nextAction: string;
    sideLabel: string;
    layer: string;
    biasLabel: string;
    biasNote: string;
    lastLabel: string;
    quoteAtMs?: number;
    warnings: string[];
    sourceNote: string;
    agree: boolean;
  };
  levels: ChartLevels | null;
  candles: Record<"1d" | "60m" | "15m" | "5m", Candle[]>;
  initialTf: "1d" | "60m" | "15m" | "5m";
  timeframes: { id: "1d" | "60m" | "15m" | "5m"; label: string }[];
  fetchedAt: string;
  habitNote: string;
}

function slim(bars: { time: string; open: number; high: number; low: number; close: number; anomaly?: boolean }[] | undefined, nowMs: number): Candle[] {
  return (bars ?? [])
    .filter((bar) => !bar.anomaly && Number.isFinite(bar.close))
    .filter((bar) => {
      const ms = Date.parse(bar.time.length === 10 ? `${bar.time}T00:00:00+08:00` : bar.time.replace(" ", "T") + "+08:00");
      return Number.isFinite(ms) && ms <= nowMs + 6 * 3_600_000;
    })
    .slice(-280)
    .map((bar) => ({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close }));
}

function placeholderSnapshot(instrument: Instrument): WorkbenchRow {
  return {
    id: instrument.id,
    symbol: instrument.name,
    contract: instrument.snapshotContract,
    venue: instrument.venue,
    column: "WATCH",
    layer: "—",
    sideLabel: "—",
    side: null,
    summary: "刚加入名单，没有 12-05 的快照。",
    invalidate: "—",
    nextAction: "等这次扫描",
    lastLabel: "—",
    tags: ["用户添加"],
    priority: instrument.priority,
    relatedGroup: instrument.relatedGroup,
    contractQuality: instrument.contractQuality,
    marketGroup: marketGroupOf(instrument),
    biasLabel: "方向过滤关",
    biasNote: "没有历史快照。",
    sourceNote: "",
  };
}

export async function loadInstrumentPage(
  id: string,
  requested: string | undefined,
  now = new Date(),
  provided?: Instrument,
): Promise<InstrumentPageData | null> {
  const instrument = provided?.id === id ? provided : findInstrument(id);
  const seed = snapshotRow(id) ?? (instrument ? placeholderSnapshot(instrument) : undefined);
  if (!instrument || !seed) return null;
  const contract = requested && contractBelongs(instrument, requested) ? requested : instrument.snapshotContract;
  const quality = contract === instrument.snapshotContract ? instrument.contractQuality : contract.endsWith("0") ? "degraded" : "main";
  const feed = await fetchBars(instrument, contract, now);
  const analysis = analyzeInstrument({
    instrument,
    contract,
    barsByTf: feed.barsByTf,
    nowMs: now.getTime(),
    missingTfs: feed.missing,
  });
  const hourly = instrument.kind === "okx_swap" ? feed.barsByTf["1H"] : feed.barsByTf["60m"];
  const candles = {
    "1d": slim(feed.barsByTf["1d"], now.getTime()),
    "60m": slim(hourly, now.getTime()),
    "15m": slim(feed.barsByTf["15m"], now.getTime()),
    "5m": slim(feed.barsByTf["5m"], now.getTime()),
  };
  let levels = analysis.levels;
  if (analysis.column !== "HARD_SIGNAL") {
    for (const entry of DOCUMENTED_LEVELS) {
      if (entry.id !== id || !documentedStillValid(entry, candles[entry.tf])) continue;
      levels = entry.levels;
      break;
    }
  }
  const sourceTf = levels?.sourceTf;
  const initialTf: InstrumentPageData["initialTf"] =
    sourceTf === "15m" ? "15m" : sourceTf === "5m" ? "5m" : sourceTf === "1d" ? "1d" : "60m";
  const show5m =
    seed.column === "HARD_SIGNAL" ||
    seed.column === "CANDIDATE" ||
    analysis.column === "HARD_SIGNAL" ||
    analysis.column === "CANDIDATE" ||
    analysis.primary?.eqTf === "5m" ||
    analysis.primary?.layer === "fast_15m" ||
    analysis.primary?.layer === "xtf";
  const timeframes: InstrumentPageData["timeframes"] = [
    { id: "1d", label: "日线" },
    { id: "60m", label: "60分钟" },
    { id: "15m", label: "15分钟" },
  ];
  if (show5m) timeframes.push({ id: "5m", label: "5分钟" });
  let lastLabel = analysis.lastLabel;
  let quoteAtMs: number | undefined;
  let aShareQuoteMissing = false;
  try {
    if (instrument.kind === "okx_swap" && instrument.okxInstId) {
      const tickers = await fetchOkxTickers([instrument.okxInstId]);
      const labeled = labelFromTicker(tickers.get(instrument.okxInstId) ?? { last: 0, ts: 0 }, now);
      if (labeled) {
        lastLabel = labeled.label;
        quoteAtMs = labeled.atMs;
      }
    } else if (instrument.kind === "a_share") {
      const quotes = await fetchAShareHq([contract]);
      const quote = quotes.find((item) => item.code === contract && !item.empty);
      const labeled = quote ? labelFromHq(quote, now) : null;
      if (labeled) {
        lastLabel = labeled.label;
        quoteAtMs = labeled.atMs;
      } else {
        aShareQuoteMissing = true;
      }
    } else {
      const quotes = await fetchHq([contract]);
      const quote = quotes.find((item) => item.code === contract && !item.empty);
      const labeled = quote ? labelFromHq(quote, now) : null;
      if (labeled) {
        lastLabel = labeled.label;
        quoteAtMs = labeled.atMs;
      }
    }
  } catch {
    // Keep the freshest bar label. Do not invent a clock.
  }
  const contractNote =
    instrument.kind === "a_share"
      ? `${contract} 按代码直取，没有换月。${instrument.notes ?? ""}`
      : quality === "degraded"
        ? `${contract} 是连续合约，不是可交易月码。`
        : contract === instrument.snapshotContract
        ? `合约沿用 ${formatShanghai(new Date("2026-12-05T17:37:00+08:00"), false)} 快照里的 ${contract}。重新扫描会按成交量再确认主力。`
        : `合约 ${contract} 来自这次扫描的主力发现。`;
  const liveColumn = aShareQuoteMissing ? "NO_DATA" : analysis.column;
  const liveWarnings = aShareQuoteMissing
    ? [...analysis.warnings, "A 股实时报价为空，旧 K 线不算这次的实时信号"]
    : analysis.warnings;
  return {
    id,
    symbol: instrument.name,
    contract,
    marketGroup: marketGroupOf(instrument),
    board: instrument.board,
    venueLabel: VENUE_LABEL[instrument.venue],
    priorityNote: instrument.notes ?? "",
    snapshot: seed,
    live: {
      column: liveColumn,
      columnLabel: COLUMN_LABEL[liveColumn],
      summary: aShareQuoteMissing ? "A 股没有拿到有效报价，不把旧 K 线当成这次的实时信号" : analysis.summary,
      invalidate: aShareQuoteMissing ? "—" : analysis.invalidate,
      nextAction: analysis.nextAction,
      sideLabel: analysis.sideLabel,
      layer: analysis.layer,
      biasLabel: analysis.biasLabel,
      biasNote: analysis.biasNote,
      lastLabel,
      quoteAtMs,
      warnings: liveWarnings,
      sourceNote: [...feed.notes, contractNote].join(" "),
      agree: liveColumn === seed.column,
    },
    levels,
    candles,
    initialTf: timeframes.some((item) => item.id === initialTf) ? initialTf : "60m",
    timeframes,
    fetchedAt: formatShanghai(now, false),
    habitNote: "笔记，不参与过滤：两次失败可以停手，大约 1:2 再考虑保本，单笔大约 1% 仓位。",
  };
}
