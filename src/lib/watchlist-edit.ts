import { aShareRiskNote, boardOfAShare, normalizeAShareCode, venueOfAShare } from "./ashare";
import type { MarketGroup } from "./markets";
import type { Instrument, Venue } from "./types";
import { WATCHLIST } from "./watchlist";

export const WATCHLIST_STORAGE_KEY = "keyshotvv-watchlist-v1";
export const MAX_WATCHLIST = 80;

const FUTURES_VENUES = new Set<Venue>(["DCE", "SHFE", "CZCE", "INE", "GFEX"]);
const PROXY_ROOTS = new Set([
  "NQ",
  "MNQ",
  "NKD",
  "NK225",
  "NI225",
  "NAS100",
  "US100",
  "JP225",
  "NDX",
  "NIKKEI",
  "NASDAQ",
]);

export interface WatchlistPatch {
  removedIds: string[];
  added: Instrument[];
  /** Epoch ms of the last edit. Used to pick between the browser and the server copy. */
  updatedAt?: number;
}

export function emptyWatchlistPatch(): WatchlistPatch {
  return { removedIds: [], added: [] };
}

export function patchIsEmpty(patch: WatchlistPatch): boolean {
  return patch.removedIds.length === 0 && patch.added.length === 0;
}

/**
 * The background tick reads the server copy, so the browser copy must not win
 * by accident. Newest edit wins; with no timestamps, an empty local patch (a
 * fresh browser) defers to the server.
 */
export function pickPatch(local: WatchlistPatch, server: WatchlistPatch): WatchlistPatch {
  const localStamp = local.updatedAt ?? 0;
  const serverStamp = server.updatedAt ?? 0;
  if (serverStamp > localStamp) return server;
  if (localStamp > serverStamp) return local;
  return patchIsEmpty(local) ? server : local;
}

/** Validate an untrusted patch from the wire or from localStorage. */
export function sanitizeWatchlistPatch(raw: unknown): WatchlistPatch | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as { removedIds?: unknown; added?: unknown; updatedAt?: unknown };
  if (!Array.isArray(item.removedIds) || !Array.isArray(item.added)) return null;
  const removedIds = [...new Set(item.removedIds.filter((id): id is string => typeof id === "string"))].slice(0, MAX_WATCHLIST);
  const added: Instrument[] = [];
  for (const rawItem of item.added.slice(0, MAX_WATCHLIST)) {
    const clean = sanitizeInstrument(rawItem);
    if (!clean) continue;
    if (WATCHLIST.some((known) => known.id === clean.id)) continue;
    if (added.some((have) => have.id === clean.id)) continue;
    added.push(clean);
  }
  if (removedIds.length + added.length > MAX_WATCHLIST) return null;
  return {
    removedIds,
    added,
    updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : undefined,
  };
}

/** Refuse A-share codes in futures/OKX forms, plus Nasdaq/Nikkei stand-ins. */
export function refusalReason(
  input: { name?: string; root?: string; instId?: string },
  allowAShare = false,
): string | null {
  const blob = `${input.name ?? ""} ${input.root ?? ""} ${input.instId ?? ""}`.toLowerCase();
  if (/纳指|日经|nasdaq|nikkei/.test(blob)) {
    return "纳指和日经不在可交易市场里，不用别的代码去代替。";
  }
  const root = (input.root ?? "").trim();
  if (!allowAShare && (/^\d{6}$/.test(root) || /^(sh|sz|bj)\d{6}$/i.test(root))) {
    return "这像 A 股代码。A 股请用单独的入口添加，别编成期货根码。";
  }
  const symbol = (input.root ?? input.instId?.split("-")[0] ?? "").toUpperCase();
  if (PROXY_ROOTS.has(symbol)) {
    return "纳指和日经不在可交易市场里，不用代理合约去代替。";
  }
  return null;
}

export function suggestedOkxGroup(root: string): MarketGroup | null {
  if (root === "BTC" || root === "ETH") return "crypto";
  if (root === "XAU" || root === "XAG") return "metals";
  if (root === "NVDA" || root === "MSFT" || root === "AAPL" || root === "META" || root === "ORCL") return "us";
  return null;
}

export function buildFuturesInstrument(input: {
  name?: string;
  venue?: string;
  root?: string;
}): Instrument | { error: string } {
  const root = (input.root ?? "").trim().toUpperCase();
  const name = (input.name ?? "").trim();
  const venue = input.venue as Venue;
  const refused = refusalReason({ name, root });
  if (refused) return { error: refused };
  if (!/^[A-Z]{1,4}$/.test(root)) return { error: "根码用 1 到 4 位字母，例如 RB。" };
  if (!FUTURES_VENUES.has(venue)) return { error: "选一个国内期货交易所。" };
  const known = WATCHLIST.find((item) => item.id === `fut.${root}`);
  if (known) return known;
  return {
    id: `fut.${root}`,
    name: (name || root).slice(0, 40),
    venue,
    kind: "futures",
    root,
    priority: "core",
    snapshotContract: `${root}0`,
    contractQuality: "degraded",
    notes: "用户添加",
    marketGroup: "futures",
  };
}

export function buildAShareInstrument(input: { name?: string; code?: string }): Instrument | { error: string } {
  const refused = refusalReason({ name: input.name, root: input.code }, true);
  if (refused) return { error: refused };
  const code = normalizeAShareCode(input.code ?? "");
  if (typeof code !== "string") return { error: code.error };
  const digits = code.slice(2);
  const board = boardOfAShare(code);
  const name = (input.name ?? "").trim().slice(0, 40) || digits;
  const known = WATCHLIST.find((item) => item.id === `ash.${digits}`);
  if (known) return known;
  return {
    id: `ash.${digits}`,
    name,
    venue: venueOfAShare(code),
    kind: "a_share",
    root: digits,
    priority: "core",
    snapshotContract: code,
    contractQuality: "main",
    marketGroup: "a_share",
    board,
    notes: aShareRiskNote(board),
  };
}

export function normalizeOkxCode(input: string): string | { error: string } {
  const text = input.trim().toUpperCase();
  if (!text) return { error: "填写 OKX 合约，例如 SOL 或 SOL-USDT-SWAP。" };
  const instId = text.includes("-") ? text : `${text}-USDT-SWAP`;
  if (!/^[A-Z0-9]{1,20}-USDT-SWAP$/.test(instId)) return { error: "只接受 USDT 永续，形如 XXX-USDT-SWAP。" };
  const root = instId.split("-")[0] ?? "";
  const refused = refusalReason({ root, instId });
  if (refused) return { error: refused };
  return instId;
}

export function normalizeYahooSymbol(input: string): string | { error: string } {
  const text = input.trim().toUpperCase();
  if (!text) return { error: "填写 Yahoo 代码，例如 EURUSD=X、NQ=F 或 CL=F。" };
  if (/^\d{6}$/.test(text) || /^(SH|SZ|BJ)\d{6}$/.test(text)) {
    return { error: "这像 A 股代码。A 股请用单独的入口添加，别编成期货根码。" };
  }
  if (!/^\^?[A-Z][A-Z0-9.^=-]{0,24}$/.test(text)) {
    return { error: "Yahoo 代码像 EURUSD=X、NQ=F、^N225 或 CL=F。" };
  }
  return text;
}

export function buildYahooInstrument(input: { name?: string; symbol?: string }): Instrument | { error: string } {
  const symbol = normalizeYahooSymbol(input.symbol ?? "");
  if (typeof symbol !== "string") return symbol;
  const known = WATCHLIST.find((item) => item.kind === "yahoo" && item.snapshotContract === symbol);
  if (known) return known;
  const slug = symbol.replace(/^\^/, "").replace(/=(?:X|F)$/, "").replace(/[^A-Z0-9]/g, "");
  if (!slug) return { error: "Yahoo 代码像 EURUSD=X、NQ=F、^N225 或 CL=F。" };
  const name = (input.name ?? "").trim().slice(0, 40) || symbol;
  return {
    id: `yf.${slug}`,
    name,
    venue: "YAHOO",
    kind: "yahoo",
    root: slug,
    priority: "core",
    snapshotContract: symbol,
    contractQuality: "main",
    marketGroup: "fx",
    notes: "用户添加",
  };
}

export function buildOkxInstrument(instId: string, group: MarketGroup | null, name?: string): Instrument | { error: string } {
  const root = instId.split("-")[0] ?? "";
  const refused = refusalReason({ name, root, instId });
  if (refused) return { error: refused };
  const resolved = suggestedOkxGroup(root) ?? group;
  if (resolved !== "us" && resolved !== "crypto" && resolved !== "metals") {
    return { error: "选一个分组：美股、加密货币或贵金属。" };
  }
  const known = WATCHLIST.find((item) => item.id === `okx.${root}`);
  if (known) return known;
  return {
    id: `okx.${root}`,
    name: (name?.trim() || root).slice(0, 40),
    venue: "OKX",
    kind: "okx_swap",
    root,
    priority: "core",
    relatedGroup: resolved === "us" ? "us_tech" : undefined,
    marketGroup: resolved,
    snapshotContract: instId,
    contractQuality: "main",
    okxInstId: instId,
    notes: "用户添加",
  };
}

export function sanitizeInstrument(raw: unknown): Instrument | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<Instrument>;
  if (typeof item.id === "string") {
    const known = WATCHLIST.find((entry) => entry.id === item.id);
    if (known) return known;
  }
  if (item.kind === "futures") {
    const built = buildFuturesInstrument({ name: item.name, venue: item.venue, root: item.root });
    return "error" in built ? null : built;
  }
  if (item.kind === "a_share") {
    const built = buildAShareInstrument({ name: item.name, code: item.snapshotContract || item.root });
    return "error" in built ? null : built;
  }
  if (item.kind === "yahoo") {
    const built = buildYahooInstrument({ name: item.name, symbol: item.snapshotContract || item.root });
    return "error" in built ? null : built;
  }
  if (item.kind === "okx_swap" && typeof item.okxInstId === "string") {
    const code = normalizeOkxCode(item.okxInstId);
    if (typeof code !== "string") return null;
    const built = buildOkxInstrument(code, item.marketGroup ?? null, item.name);
    return "error" in built ? null : built;
  }
  return null;
}

export function mergeWatchlist(patch: WatchlistPatch, defaults: Instrument[] = WATCHLIST): Instrument[] {
  const removed = new Set(patch.removedIds);
  const rows = defaults.filter((item) => !removed.has(item.id));
  const seen = new Set(rows.map((item) => item.id));
  for (const item of patch.added) {
    if (removed.has(item.id) || seen.has(item.id)) continue;
    rows.push(item);
    seen.add(item.id);
  }
  return rows;
}

export function addToPatch(patch: WatchlistPatch, instrument: Instrument, defaults: Instrument[] = WATCHLIST): WatchlistPatch {
  const isDefault = defaults.some((item) => item.id === instrument.id);
  return {
    removedIds: patch.removedIds.filter((id) => id !== instrument.id),
    added: isDefault ? patch.added.filter((item) => item.id !== instrument.id) : [...patch.added.filter((item) => item.id !== instrument.id), instrument],
  };
}

export function removeFromPatch(patch: WatchlistPatch, id: string, defaults: Instrument[] = WATCHLIST): WatchlistPatch {
  const isDefault = defaults.some((item) => item.id === id);
  return {
    removedIds: isDefault ? [...new Set([...patch.removedIds, id])] : patch.removedIds.filter((item) => item !== id),
    added: patch.added.filter((item) => item.id !== id),
  };
}

export function resolveScanUniverse(
  rawInstruments: unknown,
  rawIds: unknown,
): { instruments: Instrument[]; ids?: string[]; rejected: number } {
  if (!Array.isArray(rawInstruments)) {
    const ids = filterIds(rawIds, WATCHLIST);
    return { instruments: WATCHLIST, ids, rejected: 0 };
  }
  const instruments: Instrument[] = [];
  let rejected = 0;
  for (const raw of rawInstruments.slice(0, MAX_WATCHLIST)) {
    const item = sanitizeInstrument(raw);
    if (!item) {
      rejected += 1;
      continue;
    }
    if (instruments.some((have) => have.id === item.id)) continue;
    instruments.push(item);
  }
  return { instruments, ids: filterIds(rawIds, instruments), rejected };
}

function filterIds(rawIds: unknown, list: Instrument[]): string[] | undefined {
  if (!Array.isArray(rawIds)) return undefined;
  const known = new Set(list.map((item) => item.id));
  return rawIds.filter((id): id is string => typeof id === "string" && known.has(id));
}

export function readWatchlistPatch(storage: Storage | null): WatchlistPatch {
  if (!storage) return emptyWatchlistPatch();
  try {
    const raw = storage.getItem(WATCHLIST_STORAGE_KEY);
    if (!raw) return emptyWatchlistPatch();
    const parsed = JSON.parse(raw) as { v?: number; removedIds?: unknown; added?: unknown; updatedAt?: unknown };
    if (parsed.v !== 1) return emptyWatchlistPatch();
    const removedIds = Array.isArray(parsed.removedIds)
      ? parsed.removedIds.filter((id): id is string => typeof id === "string")
      : [];
    const added = Array.isArray(parsed.added)
      ? parsed.added.flatMap((item) => {
          const clean = sanitizeInstrument(item);
          return clean && !WATCHLIST.some((known) => known.id === clean.id) ? [clean] : [];
        })
      : [];
    return {
      removedIds,
      added,
      updatedAt: typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : undefined,
    };
  } catch {
    return emptyWatchlistPatch();
  }
}

export function writeWatchlistPatch(storage: Storage | null, patch: WatchlistPatch): void {
  try {
    storage?.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify({ v: 1, ...patch, updatedAt: Date.now() }));
  } catch {
    // Keep the in-memory watchlist usable when storage is unavailable or full.
  }
}
