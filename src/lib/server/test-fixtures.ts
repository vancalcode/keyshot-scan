import { readFileSync } from "node:fs";
import path from "node:path";
import { analyzeInstrument, type AnalyzeResult } from "../engine/analyze";
import { EMPTY_QUOTE_BUNDLE } from "../market/feed";
import { analysisToRow, materializeInstrument, type InstrumentPageData } from "../market/present";
import type { Bar, Instrument, WorkbenchRow } from "../types";

/** Same instant the engine regression uses, so the fixture signal is closed. */
export const NOW = Date.parse("2026-12-05T17:37:00+08:00");

export const SS: Instrument = {
  id: "fut.SS",
  name: "不锈钢",
  venue: "SHFE",
  kind: "futures",
  root: "SS",
  priority: "core",
  notes: "有清晰 EQ 才看重",
  snapshotContract: "SS2701",
  contractQuality: "main",
};

interface RawBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oi?: number;
}

function load(name: string): RawBar[] {
  const file = path.join(process.cwd(), "src/lib/engine/fixtures", name);
  return JSON.parse(readFileSync(file, "utf8")) as RawBar[];
}

function toBars(rows: RawBar[], timeframe: Bar["timeframe"], contract = "SS2701"): Bar[] {
  return rows.map((row) => ({
    contract,
    timeframe,
    time: row.time,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
    oi: row.oi,
    confirm: true,
    source: "sina",
  }));
}

export function ssBars(): { "1d": Bar[]; "60m": Bar[] } {
  return {
    "1d": toBars(load("ss2701-daily.json"), "1d"),
    "60m": toBars(load("ss2701-60m.json"), "60m"),
  };
}

export function ssAnalysis(): AnalyzeResult {
  return analyzeInstrument({
    instrument: SS,
    contract: "SS2701",
    barsByTf: ssBars(),
    nowMs: NOW,
  });
}

/**
 * The same saved bars with the 12-04 23:00 close lifted to 13795. The raw
 * history closes 13785 against a 13790 signal close, so SS2701 FAILS the
 * one-bar confirmation and sits in the watch column; server tests need a live
 * signal, so they use this variant instead of touching the fixture file.
 */
export function ssConfirmedBars(): { "1d": Bar[]; "60m": Bar[] } {
  const bars = ssBars();
  const next = bars["60m"].find((bar) => bar.time.startsWith("2026-12-04 23:00"));
  if (next) {
    next.close = 13795;
    next.high = Math.max(next.high, 13795);
  }
  return bars;
}

export function ssConfirmedAnalysis(): AnalyzeResult {
  return analyzeInstrument({
    instrument: SS,
    contract: "SS2701",
    barsByTf: ssConfirmedBars(),
    nowMs: NOW,
  });
}

/** One real materialized row/page, so tests exercise the same assembly the app uses. */
export function ssMaterialized(now = new Date(NOW)): { row: WorkbenchRow; page: InstrumentPageData } {
  const analysis = ssAnalysis();
  return materializeInstrument({
    instrument: SS,
    contract: "SS2701",
    quality: "main",
    analysis,
    feed: { barsByTf: ssBars(), missing: [], notes: [] },
    quotes: EMPTY_QUOTE_BUNDLE,
    now,
    seed: analysisToRow(SS, "SS2701", "main", analysis, ""),
    sourceNote: "",
  });
}

/** Confirmed variant: ENTRY column, entry 13795. */
export function ssConfirmedMaterialized(now = new Date(NOW)): { row: WorkbenchRow; page: InstrumentPageData } {
  const analysis = ssConfirmedAnalysis();
  return materializeInstrument({
    instrument: SS,
    contract: "SS2701",
    quality: "main",
    analysis,
    feed: { barsByTf: ssConfirmedBars(), missing: [], notes: [] },
    quotes: EMPTY_QUOTE_BUNDLE,
    now,
    seed: analysisToRow(SS, "SS2701", "main", analysis, ""),
    sourceNote: "",
  });
}

export function ssSeed(): WorkbenchRow {
  return analysisToRow(SS, "SS2701", "main", ssAnalysis(), "");
}
