import type { ChartLevels, ChartMarker, PriceLine, Timeframe } from "./types";

export type ChartTf = "1d" | "60m" | "15m" | "5m";

/** OKX uses `1H`, the chart tab is `60m`; `4H` has no tab. */
export function normalizeChartTf(tf: Timeframe | null | undefined): ChartTf | null {
  if (tf === "1d") return "1d";
  if (tf === "1H" || tf === "60m") return "60m";
  if (tf === "15m") return "15m";
  if (tf === "5m") return "5m";
  return null;
}

/** A payload without `sourceTf` keeps the old behaviour (draw everything). */
export function isSourceTimeframe(levels: ChartLevels | null, tf: ChartTf): boolean {
  if (!levels?.sourceTf) return true;
  return normalizeChartTf(levels.sourceTf) === tf;
}

/**
 * Two tabs own the trade plan: the signal's timeframe (`sourceTf`) and the
 * smaller timeframe that supplied the fill (`entryTf`). A 15m-refined entry
 * must be visible on the 15m chart, not only on the 1H one.
 */
export function isTradeTimeframe(levels: ChartLevels | null, tf: ChartTf): boolean {
  if (isSourceTimeframe(levels, tf)) return true;
  return levels?.entryTf != null && normalizeChartTf(levels.entryTf) === tf;
}

/**
 * Entry/stop/target are measured on the signal's own timeframe. Drawing them on
 * an unrelated timeframe is what made a 60m target look wrong on the daily
 * chart, so unrelated tabs only keep the equal levels and observations.
 */
export function chartLinesFor(levels: ChartLevels | null, tf: ChartTf): PriceLine[] {
  const lines = levels?.lines ?? [];
  if (isTradeTimeframe(levels, tf)) return lines;
  return lines.filter((line) => line.kind === "eq" || line.kind === "observation");
}

/** Signal/sweep markers stay on the source frame; the entry marker rides its fill frame. */
export function chartMarkersFor(levels: ChartLevels | null, tf: ChartTf): ChartMarker[] {
  const markers = levels?.markers ?? [];
  if (isSourceTimeframe(levels, tf)) return markers;
  if (levels?.entryTf != null && normalizeChartTf(levels.entryTf) === tf) {
    return markers.filter((marker) => marker.kind === "eq" || marker.kind === "entry");
  }
  return markers.filter((marker) => marker.kind === "eq");
}
