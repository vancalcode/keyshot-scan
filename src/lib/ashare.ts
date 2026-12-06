import type { AShareBoard, Venue } from "./types";

/** A-share code rules. Pure functions shared by validation, display and risk notes. */

type Prefix = "sh" | "sz" | "bj";

function prefixFor(digits: string): Prefix | null {
  if (/^6/.test(digits)) return "sh";
  if (/^[03]/.test(digits)) return "sz";
  if (/^[48]/.test(digits)) return "bj";
  return null;
}

/** Normalize a bare 6-digit code or an explicit sh/sz/bj code. */
export function normalizeAShareCode(input: string): string | { error: string } {
  const text = input.trim().toLowerCase();
  const explicit = text.match(/^(sh|sz|bj)(\d{6})$/);
  const bare = /^\d{6}$/.test(text) ? text : null;
  if (!explicit && !bare) return { error: "A 股代码写 6 位数字，或带 sh / sz / bj 前缀。" };

  const prefix = (explicit ? explicit[1] : null) as Prefix | null;
  const digits = explicit ? explicit[2] : bare;
  if (!digits) return { error: "A 股代码写 6 位数字，或带 sh / sz / bj 前缀。" };
  const expected = prefixFor(digits);
  if (!expected) return { error: "号段不认识。沪深用 6/0/3 开头，北交所用 8/4 开头。" };
  if (prefix && prefix !== expected) return { error: `这个号段属于 ${expected.toUpperCase()}，不要写 ${prefix.toUpperCase()}。` };
  return `${expected}${digits}`;
}

export function venueOfAShare(code: string): Venue {
  if (code.startsWith("sh")) return "SSE";
  if (code.startsWith("sz")) return "SZSE";
  return "BSE";
}

export function boardOfAShare(code: string): AShareBoard {
  const digits = code.slice(2);
  if (code.startsWith("bj")) return "北交所";
  if (code.startsWith("sh") && /^68[89]/.test(digits)) return "科创板";
  if (code.startsWith("sz") && /^30[01]/.test(digits)) return "创业板";
  return "主板";
}

/** Display-only. Never used as a filter or a signal rule. */
export function aSharePriceLimit(board: AShareBoard): number {
  if (board === "创业板" || board === "科创板") return 20;
  if (board === "北交所") return 30;
  return 10;
}

export function aShareRiskNote(board: AShareBoard): string {
  const limit = aSharePriceLimit(board);
  const st = board === "主板" ? "（ST 为 5%）" : "";
  return `${board} · 涨跌停 ${limit}%${st} · T+1 当日不能平，涨跌停会让止损失效`;
}
