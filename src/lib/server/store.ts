import { Redis } from "@upstash/redis";
import type { InstrumentPageData } from "../market/present";
import type { BoardSnapshot, SignalOutcome } from "../types";
import type { WatchlistPatch } from "../watchlist-edit";
import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationSettings } from "./settings";

const KEYS = {
  watchlist: "ks:watchlist",
  board: "ks:board",
  pages: "ks:pages",
  signal: (key: string) => `ks:sig:${key}`,
  tick: "ks:tick",
  mail: (day: string) => `ks:mail:${day}`,
  lock: (name: string) => `ks:lock:${name}`,
  journal: "ks:journal",
  archive: "ks:archive",
  notifySettings: "ks:notify-settings",
  entryFirst: "ks:entry-first",
} as const;

/** A signal that keeps re-appearing on the same bar should not re-send for weeks. */
export const SIGNAL_TTL_SEC = 45 * 24 * 60 * 60;
const BOARD_TTL_SEC = 3 * 24 * 60 * 60;
const PAGES_TTL_SEC = 7 * 24 * 60 * 60;
const TICK_TTL_SEC = 3 * 24 * 60 * 60;
const MAIL_TTL_SEC = 2 * 24 * 60 * 60;
const JOURNAL_TTL_SEC = 180 * 24 * 60 * 60;
const ARCHIVE_TTL_SEC = 365 * 24 * 60 * 60;
const ENTRY_FIRST_TTL_SEC = 180 * 24 * 60 * 60;

/** When this scanner first saw a signal on the entry board (Shanghai wall clock). */
export interface EntryFirstRecord {
  at: string;
  atMs: number;
}

export interface StoredBoard {
  savedAt: number;
  board: BoardSnapshot;
}

export interface StoredPage {
  savedAt: number;
  page: InstrumentPageData;
}

export interface StoredWatchlist extends WatchlistPatch {
  updatedAt: number;
}

export interface TickRecord {
  at: string;
  atMs: number;
  groups: string[];
  scanned: number;
  hard: number;
  newSignals: number;
  mailed: number;
  /** WeCom messages actually sent this tick. */
  notified?: number;
  /** Signals sitting on the entry board this tick. */
  entries?: number;
  /** Signals sitting on the hard-signal board this tick. */
  hardSignals?: number;
  closed: number;
  archived?: number;
  errors: string[];
  partial: boolean;
  durationMs: number;
  skipped?: string;
  store: TickStore["kind"];
}

/** One hard signal, from the moment it opened until it closed. */
export interface SignalRecord {
  key: string;
  id: string;
  symbol: string;
  contract: string;
  side: string;
  layer: string;
  entry?: number;
  stop?: number;
  targets: { price: number; label: string }[];
  signalTime?: string;
  openedAt: string;
  openedAtMs: number;
  lastSeenAtMs: number;
  score: number;
  status: "active" | "closed";
  outcome?: SignalOutcome;
  closedAt?: string;
  closedAtMs?: number;
  note?: string;
}

/**
 * A finished trade kept for review. Written once when every target is hit or
 * the stop is taken; later行情 never changes a frozen archive record.
 */
export interface ArchiveRecord {
  key: string;
  id: string;
  symbol: string;
  contract: string;
  side: string;
  layer: string;
  entry?: number;
  stop?: number;
  targets: { price: number; label: string }[];
  signalTime?: string;
  openedAt: string;
  closedAt: string;
  closedAtMs: number;
  outcome: "target" | "stopped";
  score: number;
  note?: string;
}

export interface TickStore {
  readonly kind: "redis" | "memory";
  getWatchlist(): Promise<StoredWatchlist | null>;
  setWatchlist(patch: StoredWatchlist): Promise<void>;
  getBoard(): Promise<StoredBoard | null>;
  setBoard(board: BoardSnapshot): Promise<void>;
  getPage(id: string): Promise<StoredPage | null>;
  putPages(pages: Map<string, InstrumentPageData>): Promise<void>;
  getSignalKeys(keys: string[]): Promise<Set<string>>;
  markSignals(keys: string[], at: string): Promise<void>;
  getTick(): Promise<TickRecord | null>;
  setTick(record: TickRecord): Promise<void>;
  incrMailCount(day: string): Promise<number>;
  acquireLock(name: string, ttlSec: number): Promise<boolean>;
  releaseLock(name: string): Promise<void>;
  getJournal(): Promise<SignalRecord[]>;
  upsertJournal(record: SignalRecord): Promise<void>;
  getArchive(): Promise<ArchiveRecord[]>;
  addArchive(record: ArchiveRecord): Promise<void>;
  getNotifySettings(): Promise<NotificationSettings>;
  setNotifySettings(settings: NotificationSettings): Promise<void>;
  /** First write wins: a later re-detection must not move the first-seen time. */
  getEntryFirst(keys: string[]): Promise<Record<string, EntryFirstRecord>>;
  markEntryFirst(records: { key: string; at: string; atMs: number }[]): Promise<void>;
}

/** Upstash returns parsed JSON for JSON-looking strings and strings otherwise. */
function decode<T>(value: unknown): T | null {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  if (typeof value === "object") return value as T;
  return null;
}

export function createUpstashStore(redis: Redis): TickStore {
  return {
    kind: "redis",
    async getWatchlist() {
      return decode<StoredWatchlist>(await redis.get(KEYS.watchlist));
    },
    async setWatchlist(patch) {
      await redis.set(KEYS.watchlist, JSON.stringify(patch));
    },
    async getBoard() {
      return decode<StoredBoard>(await redis.get(KEYS.board));
    },
    async setBoard(board) {
      await redis.set(KEYS.board, JSON.stringify({ savedAt: Date.now(), board }), { ex: BOARD_TTL_SEC });
    },
    async getPage(id) {
      return decode<StoredPage>(await redis.hget(KEYS.pages, id));
    },
    async putPages(pages) {
      if (pages.size === 0) return;
      const savedAt = Date.now();
      const entries: Record<string, string> = {};
      for (const [id, page] of pages) entries[id] = JSON.stringify({ savedAt, page });
      await redis.hset(KEYS.pages, entries);
      await redis.expire(KEYS.pages, PAGES_TTL_SEC);
    },
    async getSignalKeys(keys) {
      const found = new Set<string>();
      if (keys.length === 0) return found;
      const pipeline = redis.pipeline();
      for (const key of keys) pipeline.get(KEYS.signal(key));
      const results = await pipeline.exec();
      results.forEach((entry, index) => {
        const value = Array.isArray(entry) ? entry[1] : entry;
        if (value != null) found.add(keys[index]);
      });
      return found;
    },
    async markSignals(keys, at) {
      if (keys.length === 0) return;
      const pipeline = redis.pipeline();
      for (const key of keys) pipeline.set(KEYS.signal(key), JSON.stringify({ at }), { ex: SIGNAL_TTL_SEC });
      await pipeline.exec();
    },
    async getTick() {
      return decode<TickRecord>(await redis.get(KEYS.tick));
    },
    async setTick(record) {
      await redis.set(KEYS.tick, JSON.stringify(record), { ex: TICK_TTL_SEC });
    },
    async incrMailCount(day) {
      const key = KEYS.mail(day);
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, MAIL_TTL_SEC);
      return count;
    },
    async acquireLock(name, ttlSec) {
      const result = await redis.set(KEYS.lock(name), "1", { nx: true, ex: ttlSec });
      return result === "OK";
    },
    async releaseLock(name) {
      await redis.del(KEYS.lock(name));
    },
    async getJournal() {
      const all = await redis.hgetall(KEYS.journal);
      const records: SignalRecord[] = [];
      for (const value of Object.values(all ?? {})) {
        const record = decode<SignalRecord>(value);
        if (record) records.push(record);
      }
      return records.sort((a, b) => b.openedAtMs - a.openedAtMs);
    },
    async upsertJournal(record) {
      await redis.hset(KEYS.journal, { [record.key]: JSON.stringify(record) });
      await redis.expire(KEYS.journal, JOURNAL_TTL_SEC);
    },
    async getArchive() {
      const all = await redis.hgetall(KEYS.archive);
      const records: ArchiveRecord[] = [];
      for (const value of Object.values(all ?? {})) {
        const record = decode<ArchiveRecord>(value);
        if (record) records.push(record);
      }
      return records.sort((a, b) => b.closedAtMs - a.closedAtMs);
    },
    async addArchive(record) {
      // hsetnx: a frozen snapshot is never overwritten by later行情.
      await redis.hsetnx(KEYS.archive, record.key, JSON.stringify(record));
      await redis.expire(KEYS.archive, ARCHIVE_TTL_SEC);
    },
    async getNotifySettings() {
      const stored = decode<NotificationSettings>(await redis.get(KEYS.notifySettings));
      return stored ? { ...DEFAULT_NOTIFICATION_SETTINGS, ...stored } : { ...DEFAULT_NOTIFICATION_SETTINGS };
    },
    async setNotifySettings(settings) {
      await redis.set(KEYS.notifySettings, JSON.stringify(settings));
    },
    async getEntryFirst(keys) {
      const found: Record<string, EntryFirstRecord> = {};
      if (keys.length === 0) return found;
      const pipeline = redis.pipeline();
      for (const key of keys) pipeline.hget(KEYS.entryFirst, key);
      const results = await pipeline.exec();
      results.forEach((entry, index) => {
        const value = Array.isArray(entry) ? entry[1] : entry;
        const record = decode<EntryFirstRecord>(value);
        if (record && Number.isFinite(record.atMs)) found[keys[index]] = record;
      });
      return found;
    },
    async markEntryFirst(records) {
      if (records.length === 0) return;
      const pipeline = redis.pipeline();
      for (const record of records) {
        pipeline.hsetnx(KEYS.entryFirst, record.key, JSON.stringify({ at: record.at, atMs: record.atMs }));
      }
      await pipeline.exec();
      await redis.expire(KEYS.entryFirst, ENTRY_FIRST_TTL_SEC);
    },
  };
}

/** Local dev and tests: same contract, state dies with the process. */
export function createMemoryStore(): TickStore {
  let watchlist: StoredWatchlist | null = null;
  let board: StoredBoard | null = null;
  let tick: TickRecord | null = null;
  const pages = new Map<string, StoredPage>();
  const signals = new Map<string, string>();
  const mail = new Map<string, number>();
  const locks = new Map<string, number>();
  const journal = new Map<string, SignalRecord>();
  const archive = new Map<string, ArchiveRecord>();
  let notifySettings: NotificationSettings = { ...DEFAULT_NOTIFICATION_SETTINGS };
  const entryFirst = new Map<string, EntryFirstRecord>();
  return {
    kind: "memory",
    async getWatchlist() {
      return watchlist;
    },
    async setWatchlist(patch) {
      watchlist = patch;
    },
    async getBoard() {
      return board;
    },
    async setBoard(next) {
      board = { savedAt: Date.now(), board: next };
    },
    async getPage(id) {
      return pages.get(id) ?? null;
    },
    async putPages(next) {
      const savedAt = Date.now();
      for (const [id, page] of next) pages.set(id, { savedAt, page });
    },
    async getSignalKeys(keys) {
      return new Set(keys.filter((key) => signals.has(key)));
    },
    async markSignals(keys, at) {
      for (const key of keys) signals.set(key, at);
    },
    async getTick() {
      return tick;
    },
    async setTick(record) {
      tick = record;
    },
    async incrMailCount(day) {
      const next = (mail.get(day) ?? 0) + 1;
      mail.set(day, next);
      return next;
    },
    async acquireLock(name, ttlSec) {
      const until = locks.get(name) ?? 0;
      if (until > Date.now()) return false;
      locks.set(name, Date.now() + ttlSec * 1000);
      return true;
    },
    async releaseLock(name) {
      locks.delete(name);
    },
    async getJournal() {
      return [...journal.values()].sort((a, b) => b.openedAtMs - a.openedAtMs);
    },
    async upsertJournal(record) {
      journal.set(record.key, record);
    },
    async getArchive() {
      return [...archive.values()].sort((a, b) => b.closedAtMs - a.closedAtMs);
    },
    async addArchive(record) {
      if (!archive.has(record.key)) archive.set(record.key, record);
    },
    async getNotifySettings() {
      return { ...notifySettings };
    },
    async setNotifySettings(settings) {
      notifySettings = { ...settings };
    },
    async getEntryFirst(keys) {
      const found: Record<string, EntryFirstRecord> = {};
      for (const key of keys) {
        const record = entryFirst.get(key);
        if (record) found[key] = record;
      }
      return found;
    },
    async markEntryFirst(records) {
      for (const record of records) {
        if (!entryFirst.has(record.key)) {
          entryFirst.set(record.key, { at: record.at, atMs: record.atMs });
        }
      }
    },
  };
}

let singleton: TickStore | null = null;

/**
 * Dev has one Node process but Next bundles each route separately, so a plain
 * module singleton is not shared between /api/cron/tick and the pages. Hanging
 * the memory store off globalThis makes `npm run dev` behave like one server.
 * In production each serverless instance still has its own copy, which is why
 * Upstash (or another shared store) is required there.
 */
function memoryStore(): TickStore {
  const box = globalThis as typeof globalThis & { __keyshotMemoryStore?: TickStore };
  box.__keyshotMemoryStore ??= createMemoryStore();
  return box.__keyshotMemoryStore;
}

/**
 * Redis when the Marketplace integration is configured, otherwise an in-memory
 * store so `npm run dev` and tests still work. The tick endpoint reports which
 * one is active; memory means no cache and no cross-instance dedupe.
 */
export function createStore(): TickStore {
  if (singleton) return singleton;
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (url && token) {
    singleton = createUpstashStore(new Redis({ url, token }));
  } else {
    console.warn("[keyshot] 没有配置 Upstash Redis，后台缓存和邮件去重退化为进程内存储");
    singleton = memoryStore();
  }
  return singleton;
}
