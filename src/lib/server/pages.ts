import type { InstrumentPageData } from "../market/present";
import { createStore, type TickStore } from "./store";

/** Below this age a cached page is served as-is without a background refresh. */
export const PAGE_FRESH_MS = 60 * 1000;
/** Above this age the cache is ignored and the page fetches live. */
export const PAGE_TTL_MS = 15 * 60 * 1000;

export interface CachedPage {
  page: InstrumentPageData;
  ageMs: number;
  stale: boolean;
}

/**
 * The background tick writes pages, so opening a symbol right after a scan is a
 * single Redis read instead of five upstream requests. A miss (or an expired
 * entry) falls through to the live path and is written back by the caller.
 */
export async function readCachedPage(
  id: string,
  contract?: string,
  store?: TickStore,
): Promise<CachedPage | null> {
  const target = store ?? createStore();
  let hit;
  try {
    hit = await target.getPage(id);
  } catch {
    return null;
  }
  if (!hit) return null;
  const ageMs = Date.now() - hit.page.fetchedAtMs;
  if (!Number.isFinite(ageMs) || ageMs > PAGE_TTL_MS) return null;
  if (contract && contract !== hit.page.contract) return null;
  const stale = ageMs > PAGE_FRESH_MS;
  return { page: { ...hit.page, stale }, ageMs, stale };
}

export async function writeCachedPage(page: InstrumentPageData, store?: TickStore): Promise<void> {
  const target = store ?? createStore();
  try {
    await target.putPages(new Map([[page.id, page]]));
  } catch {
    // A cache write must never break the page itself.
  }
}
