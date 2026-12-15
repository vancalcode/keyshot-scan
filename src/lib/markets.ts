import type { Instrument, MarketGroup } from "./types";
import { WATCHLIST } from "./watchlist";

export type { MarketGroup } from "./types";

/** Top-level board groups. OKX is split; XAU/XAG are not stocks or crypto. */
export const MARKET_GROUPS: { id: MarketGroup; label: string }[] = [
  { id: "futures", label: "国内期货" },
  { id: "a_share", label: "A 股" },
  { id: "us", label: "美股" },
  { id: "crypto", label: "加密货币" },
  { id: "metals", label: "贵金属" },
  { id: "fx", label: "外汇/指数/原油" },
];

export function marketGroupOf(
  instrument: Pick<Instrument, "kind" | "root" | "relatedGroup" | "marketGroup">,
): MarketGroup {
  if (instrument.kind === "yahoo") return "fx";
  if (instrument.kind === "a_share") return "a_share";
  if (instrument.kind === "futures") return "futures";
  if (
    instrument.marketGroup === "us" ||
    instrument.marketGroup === "crypto" ||
    instrument.marketGroup === "metals" ||
    instrument.marketGroup === "fx"
  ) {
    return instrument.marketGroup;
  }
  if (instrument.relatedGroup === "us_tech") return "us";
  if (instrument.root === "BTC" || instrument.root === "ETH") return "crypto";
  return "metals";
}

export function instrumentsInGroup(group: MarketGroup, list: Instrument[] = WATCHLIST): Instrument[] {
  return list.filter((item) => marketGroupOf(item) === group);
}
