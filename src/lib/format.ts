import type { ColumnStatus, Timeframe, Venue } from "./types";

export function trimPrice(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 1 : abs >= 100 ? 2 : abs >= 1 ? 2 : 4;
  return value.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}

export function tfLabel(tf: Timeframe): string {
  if (tf === "1d") return "日线";
  if (tf === "4H") return "4小时";
  if (tf === "1H" || tf === "60m") return "60分钟";
  if (tf === "15m") return "15分钟";
  return "5分钟";
}

export const COLUMN_LABEL: Record<ColumnStatus, string> = {
  HARD_SIGNAL: "硬信号",
  CANDIDATE: "候选",
  WATCH: "待观察",
  NO_STRUCTURE: "暂无格局",
  NO_DATA: "缺数据",
};

export const COLUMN_ORDER: ColumnStatus[] = [
  "HARD_SIGNAL",
  "CANDIDATE",
  "WATCH",
  "NO_STRUCTURE",
  "NO_DATA",
];

export const VENUE_LABEL: Record<Venue, string> = {
  DCE: "大商所",
  SHFE: "上期所",
  CZCE: "郑商所",
  INE: "上期能源",
  GFEX: "广期所",
  OKX: "OKX",
};

export function columnTone(column: ColumnStatus): string {
  if (column === "HARD_SIGNAL") return "text-up";
  if (column === "CANDIDATE") return "text-cand";
  if (column === "WATCH") return "text-watch";
  if (column === "NO_DATA") return "text-nodata";
  return "text-muted";
}
