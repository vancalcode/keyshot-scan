import { DEFAULT_CONFIG } from "../config";
import { analyzeInstrument, type AnalyzeResult } from "../engine/analyze";
import { COLUMN_LABEL, VENUE_LABEL } from "../format";
import { formatShanghai } from "../time";
import type { BoardSnapshot, Candle, ChartLevels, ColumnStatus, Instrument, WorkbenchRow } from "../types";
import { SS_DOCUMENTED_LEVELS, snapshotRow } from "../snapshot";
import { contractBelongs, findInstrument, WATCHLIST } from "../watchlist";
import { candidateCodes, contractFromQuotes, fetchBars, fetchHq } from "./feed";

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

async function scanOne(
  instrument: Instrument,
  now: Date,
  resolved: { code: string; quality: "main" | "degraded"; note: string },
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
  return { row: analysisToRow(instrument, resolved.code, resolved.quality, analysis, source), score: analysis.score };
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

export async function runScan(now = new Date()): Promise<BoardSnapshot> {
  const deadline = now.getTime() + 50_000;
  const errors: string[] = [];
  const codeMap = new Map<string, string[]>();
  const allCodes: string[] = [];
  for (const instrument of WATCHLIST) {
    const codes = candidateCodes(instrument, now);
    codeMap.set(instrument.id, codes);
    allCodes.push(...codes);
  }
  let quotes: Awaited<ReturnType<typeof fetchHq>> = [];
  try {
    quotes = await fetchHq([...new Set(allCodes)]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "主力列表失败";
    errors.push(`主力列表没有拉到（${message}），期货沿用快照合约`);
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
  const ordered = WATCHLIST.slice().sort((a, b) => {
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
        items.push(await scanOne(instrument, now, resolvedFor(instrument)));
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
  const order = new Map(WATCHLIST.map((item, index) => [item.id, index]));
  items.sort((a, b) => COLUMN_RANK[a.row.column] - COLUMN_RANK[b.row.column] || (order.get(a.row.id) ?? 0) - (order.get(b.row.id) ?? 0));
  return {
    origin: "live",
    scannedAt: formatShanghai(now, false),
    title: "刚刚的公开行情",
    cutoffNote: "实时拉取。国内期货夜盘与日盘、OKX 加密和贵金属、美股永续的交易时段不一样。未收盘 K 只显示，不升硬信号。",
    rows: items.map((item) => item.row),
    errors,
  };
}

export interface InstrumentPageData {
  id: string;
  symbol: string;
  contract: string;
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

function ssStillValid(candles: Candle[]): boolean {
  const index = candles.findIndex(
    (candle) => candle.time.startsWith("2026-12-04 22:00") && candle.low === 13740 && candle.close === 13790,
  );
  if (index < 0) return false;
  return candles.slice(index + 1).every((candle) => candle.close >= 13740);
}

export async function loadInstrumentPage(id: string, requested: string | undefined, now = new Date()): Promise<InstrumentPageData | null> {
  const instrument = findInstrument(id);
  const seed = snapshotRow(id);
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
  if (id === "fut.SS" && analysis.column !== "HARD_SIGNAL" && ssStillValid(candles["60m"])) {
    levels = SS_DOCUMENTED_LEVELS;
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
  const contractNote =
    quality === "degraded"
      ? `${contract} 是连续合约，不是可交易月码。`
      : contract === instrument.snapshotContract
        ? `合约沿用 ${formatShanghai(new Date("2026-12-05T17:37:00+08:00"), false)} 快照里的 ${contract}。重新扫描会按成交量再确认主力。`
        : `合约 ${contract} 来自这次扫描的主力发现。`;
  return {
    id,
    symbol: instrument.name,
    contract,
    venueLabel: VENUE_LABEL[instrument.venue],
    priorityNote: instrument.notes ?? "",
    snapshot: seed,
    live: {
      column: analysis.column,
      columnLabel: COLUMN_LABEL[analysis.column],
      summary: analysis.summary,
      invalidate: analysis.invalidate,
      nextAction: analysis.nextAction,
      sideLabel: analysis.sideLabel,
      layer: analysis.layer,
      biasLabel: analysis.biasLabel,
      biasNote: analysis.biasNote,
      lastLabel: analysis.lastLabel,
      warnings: analysis.warnings,
      sourceNote: [...feed.notes, contractNote].join(""),
      agree: analysis.column === seed.column,
    },
    levels,
    candles,
    initialTf: timeframes.some((item) => item.id === initialTf) ? initialTf : "60m",
    timeframes,
    fetchedAt: formatShanghai(now, false),
    habitNote: "笔记，不参与过滤：两次失败可以停手，大约 1:2 再考虑保本，单笔大约 1% 仓位。",
  };
}
