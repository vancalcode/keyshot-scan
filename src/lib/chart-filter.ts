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
 * Entry/stop/target are measured on the signal's own timeframe. Drawing them on
 * another timeframe is what made a 60m target look wrong on the daily chart, so
 * other tabs only keep the equal levels and observations.
 */
export function chartLinesFor(levels: ChartLevels | null, tf: ChartTf): PriceLine[] {
  const lines = levels?.lines ?? [];
  if (isSourceTimeframe(levels, tf)) return lines;
  return lines.filter((line) => line.kind === "eq" || line.kind === "observation");
}

/** The signal marker belongs to the source timeframe; equal-level touches survive. */
export function chartMarkersFor(levels: ChartLevels | null, tf: ChartTf): ChartMarker[] {
  const markers = levels?.markers ?? [];
  if (isSourceTimeframe(levels, tf)) return markers;
  return markers.filter((marker) => marker.kind === "eq");
}
