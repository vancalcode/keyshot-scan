import type { Instrument } from "./types";

/**
 * Final watchlist from design doc section 5. Nothing outside this list is scanned.
 * 沪金 / 沪银 are excluded on purpose; gold and silver are OKX XAU / XAG.
 * 焦炭 and 菜粕 stay off. Nasdaq and Nikkei are not OKX or domestic stand-ins;
 * US Tech 100 and Japan 225 live on Yahoo in the 外汇/指数/原油 group.
 * A-shares are added manually only — no invented tickers here.
 */
export const WATCHLIST: Instrument[] = [
  { id: "fut.JD", name: "鸡蛋", venue: "DCE", kind: "futures", root: "JD", priority: "core", snapshotContract: "JD2701", contractQuality: "main" },
  { id: "fut.JM", name: "焦煤", venue: "DCE", kind: "futures", root: "JM", priority: "core", snapshotContract: "JM2701", contractQuality: "main", notes: "焦炭默认不看" },
  { id: "fut.I", name: "铁矿", venue: "DCE", kind: "futures", root: "I", priority: "core", snapshotContract: "I2705", contractQuality: "main" },
  { id: "fut.A", name: "豆一", venue: "DCE", kind: "futures", root: "A", priority: "core", snapshotContract: "A2701", contractQuality: "main" },
  { id: "fut.M", name: "豆粕", venue: "DCE", kind: "futures", root: "M", priority: "core", snapshotContract: "M2701", contractQuality: "main", notes: "菜粕不看" },
  { id: "fut.LH", name: "生猪", venue: "DCE", kind: "futures", root: "LH", priority: "core", snapshotContract: "LH2703", contractQuality: "main" },
  { id: "fut.SR", name: "白糖", venue: "CZCE", kind: "futures", root: "SR", priority: "core", snapshotContract: "SR0", contractQuality: "degraded", notes: "郑商所月码当时没解析到，用连续合约" },
  { id: "fut.RU", name: "天然橡胶", venue: "SHFE", kind: "futures", root: "RU", priority: "core", snapshotContract: "RU2705", contractQuality: "main" },
  { id: "fut.P", name: "棕榈油", venue: "DCE", kind: "futures", root: "P", priority: "core", snapshotContract: "P2705", contractQuality: "main" },
  { id: "fut.SN", name: "沪锡", venue: "SHFE", kind: "futures", root: "SN", priority: "core", snapshotContract: "SN2701", contractQuality: "main" },
  { id: "fut.NI", name: "沪镍", venue: "SHFE", kind: "futures", root: "NI", priority: "core", snapshotContract: "NI2701", contractQuality: "main" },
  { id: "fut.EC", name: "欧线集运", venue: "INE", kind: "futures", root: "EC", priority: "core", snapshotContract: "EC2701", contractQuality: "main" },
  { id: "fut.UR", name: "尿素", venue: "CZCE", kind: "futures", root: "UR", priority: "core", snapshotContract: "UR0", contractQuality: "degraded", notes: "郑商所月码当时没解析到，用连续合约" },
  { id: "fut.SS", name: "不锈钢", venue: "SHFE", kind: "futures", root: "SS", priority: "core", snapshotContract: "SS2701", contractQuality: "main", notes: "有清晰 EQ 才看重" },
  { id: "fut.LC", name: "碳酸锂", venue: "GFEX", kind: "futures", root: "LC", priority: "conditional", snapshotContract: "LC2705", contractQuality: "main", notes: "有结构才看" },
  { id: "fut.MA", name: "甲醇", venue: "CZCE", kind: "futures", root: "MA", priority: "conditional", snapshotContract: "MA0", contractQuality: "degraded", notes: "偏日内；月码降级为连续" },
  { id: "fut.CU", name: "沪铜", venue: "SHFE", kind: "futures", root: "CU", priority: "conditional", snapshotContract: "CU2701", contractQuality: "main", notes: "本人更偏好锡镍" },
  { id: "okx.XAU", name: "XAU", venue: "OKX", kind: "okx_swap", root: "XAU", priority: "core", snapshotContract: "XAU-USDT-SWAP", contractQuality: "main", okxInstId: "XAU-USDT-SWAP" },
  { id: "okx.XAG", name: "XAG", venue: "OKX", kind: "okx_swap", root: "XAG", priority: "user_override", snapshotContract: "XAG-USDT-SWAP", contractQuality: "main", okxInstId: "XAG-USDT-SWAP", notes: "Keyshotvv 不看白银；黄总要求按同一硬规则扫" },
  { id: "okx.BTC", name: "BTC", venue: "OKX", kind: "okx_swap", root: "BTC", priority: "core", snapshotContract: "BTC-USDT-SWAP", contractQuality: "main", okxInstId: "BTC-USDT-SWAP" },
  { id: "okx.ETH", name: "ETH", venue: "OKX", kind: "okx_swap", root: "ETH", priority: "core", snapshotContract: "ETH-USDT-SWAP", contractQuality: "main", okxInstId: "ETH-USDT-SWAP" },
  { id: "okx.NVDA", name: "NVDA", venue: "OKX", kind: "okx_swap", root: "NVDA", priority: "core", relatedGroup: "us_tech", snapshotContract: "NVDA-USDT-SWAP", contractQuality: "main", okxInstId: "NVDA-USDT-SWAP" },
  { id: "okx.MSFT", name: "MSFT", venue: "OKX", kind: "okx_swap", root: "MSFT", priority: "core", relatedGroup: "us_tech", snapshotContract: "MSFT-USDT-SWAP", contractQuality: "main", okxInstId: "MSFT-USDT-SWAP" },
  { id: "okx.AAPL", name: "AAPL", venue: "OKX", kind: "okx_swap", root: "AAPL", priority: "core", relatedGroup: "us_tech", snapshotContract: "AAPL-USDT-SWAP", contractQuality: "main", okxInstId: "AAPL-USDT-SWAP" },
  { id: "okx.META", name: "META", venue: "OKX", kind: "okx_swap", root: "META", priority: "core", relatedGroup: "us_tech", snapshotContract: "META-USDT-SWAP", contractQuality: "main", okxInstId: "META-USDT-SWAP" },
  { id: "okx.ORCL", name: "ORCL", venue: "OKX", kind: "okx_swap", root: "ORCL", priority: "core", relatedGroup: "us_tech", snapshotContract: "ORCL-USDT-SWAP", contractQuality: "main", okxInstId: "ORCL-USDT-SWAP" },
  { id: "yf.EURUSD", name: "EUR/USD", venue: "YAHOO", kind: "yahoo", root: "EURUSD", priority: "core", snapshotContract: "EURUSD=X", contractQuality: "main", marketGroup: "fx" },
  { id: "yf.GBPUSD", name: "GBP/USD", venue: "YAHOO", kind: "yahoo", root: "GBPUSD", priority: "core", snapshotContract: "GBPUSD=X", contractQuality: "main", marketGroup: "fx" },
  { id: "yf.USDJPY", name: "USD/JPY", venue: "YAHOO", kind: "yahoo", root: "USDJPY", priority: "core", snapshotContract: "USDJPY=X", contractQuality: "main", marketGroup: "fx" },
  { id: "yf.AUDUSD", name: "AUD/USD", venue: "YAHOO", kind: "yahoo", root: "AUDUSD", priority: "core", snapshotContract: "AUDUSD=X", contractQuality: "main", marketGroup: "fx" },
  { id: "yf.NZDUSD", name: "NZD/USD", venue: "YAHOO", kind: "yahoo", root: "NZDUSD", priority: "core", snapshotContract: "NZDUSD=X", contractQuality: "main", marketGroup: "fx" },
  { id: "yf.USDCHF", name: "USD/CHF", venue: "YAHOO", kind: "yahoo", root: "USDCHF", priority: "core", snapshotContract: "USDCHF=X", contractQuality: "main", marketGroup: "fx" },
  { id: "yf.NQ", name: "US Tech 100", venue: "YAHOO", kind: "yahoo", root: "NQ", priority: "core", snapshotContract: "NQ=F", contractQuality: "main", marketGroup: "fx", yahooFallbacks: ["^NDX"], notes: "USTEC/NDX。主代码 NQ=F，备用 ^NDX" },
  { id: "yf.NIY", name: "Japan 225", venue: "YAHOO", kind: "yahoo", root: "NIY", priority: "core", snapshotContract: "NIY=F", contractQuality: "main", marketGroup: "fx", yahooFallbacks: ["^N225"], notes: "JP225。主代码 NIY=F（CME，日内更完整），备用 ^N225" },
  { id: "yf.CL", name: "Crude Oil", venue: "YAHOO", kind: "yahoo", root: "CL", priority: "core", snapshotContract: "CL=F", contractQuality: "main", marketGroup: "fx", notes: "WTI" },
];

export function findInstrument(id: string): Instrument | undefined {
  return WATCHLIST.find((item) => item.id === id);
}

export function contractBelongs(instrument: Instrument, code: string): boolean {
  if (instrument.kind === "okx_swap") return code === instrument.okxInstId;
  if (instrument.kind === "a_share") return code === instrument.snapshotContract;
  if (instrument.kind === "yahoo") {
    return code === instrument.snapshotContract || (instrument.yahooFallbacks ?? []).includes(code);
  }
  if (code === `${instrument.root}0`) return true;
  if (!code.startsWith(instrument.root)) return false;
  return /^\d+$/.test(code.slice(instrument.root.length));
}
