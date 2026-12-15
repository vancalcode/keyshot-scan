import type { ColumnStatus, Timeframe, Venue } from "./types";

export function trimPrice(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 100 ? 3 : abs >= 10 ? 2 : 5;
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
  ENTRY: "入场",
  CANDIDATE: "候选",
  WATCH: "待观察",
  NO_STRUCTURE: "暂无格局",
  NO_DATA: "缺数据",
};

export const COLUMN_ORDER: ColumnStatus[] = [
  "ENTRY",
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
  SSE: "上交所",
  SZSE: "深交所",
  BSE: "北交所",
  YAHOO: "Yahoo",
};

export function columnTone(column: ColumnStatus): string {
  if (column === "ENTRY") return "text-up";
  if (column === "HARD_SIGNAL") return "text-up";
  if (column === "CANDIDATE") return "text-cand";
  if (column === "WATCH") return "text-watch";
  if (column === "NO_DATA") return "text-nodata";
  return "text-muted";
}

/**
 * Quote labels are display strings, not a single format: live quotes look like
 * "13830 · 14:16", while the 12-05 snapshot uses "日线收 13830 · 12-04".
 * Split them so a card can lead with the price without losing the wording.
 */
export function splitQuoteLabel(label: string): { prefix: string; price: string; stamp: string } {
  const trimmed = label.trim();
  if (!trimmed || trimmed === "—") return { prefix: "", price: "", stamp: "" };
  const [head = "", ...rest] = label.split(" · ");
  const stamp = rest.join(" · ");
  // A bare month-day ("12-04") is a timestamp, not a price.
  if (/^\d{2}-\d{2}$/.test(head.trim())) {
    return { prefix: "", price: "", stamp: [head.trim(), stamp].filter(Boolean).join(" · ") };
  }
  const match = head.match(/-?\d[\d,.]*/);
  if (!match) return { prefix: "", price: head, stamp };
  return { prefix: head.replace(match[0], "").trim(), price: match[0], stamp };
}
