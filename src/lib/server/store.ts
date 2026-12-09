import { Redis } from "@upstash/redis";
import fs from "node:fs";
import path from "node:path";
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
  notifyLog: "ks:notify-log",
} as const;

/** A signal that keeps re-appearing on the same bar should not re-send for weeks. */
export const SIGNAL_TTL_SEC = 45 * 24 * 60 * 60;
const BOARD_TTL_SEC = 3 * 24 * 60 * 60;
const PAGES_TTL_SEC = 7 * 24 * 60 * 60;
const TICK_TTL_SEC = 3 * 24 * 60 * 60;
const MAIL_TTL_SEC = 2 * 24 * 60 * 60;
const JOURNAL_TTL_SEC = 180 * 24 * 60 * 60;
const NOTIFY_LOG_TTL_SEC = 30 * 24 * 60 * 60;
const NOTIFY_LOG_MAX = 200;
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
  /** Signals skipped because they were older than the alert window. */
  stale?: number;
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

/** One attempted notification, kept so the alerts themselves can be reviewed. */
export interface NotifyLogRecord {
  at: string;
  atMs: number;
  kind: "硬信号" | "入场确认";
  key: string;
  symbol: string;
  contract: string;
  side: string;
  signalTime?: string;
  entryTime?: string;
  /** sent = 发出了；stale = 信号太旧没发；failed = 发了但失败 */
  action: "sent" | "stale" | "failed";
  error?: string;
}

export interface TickStore {
  readonly kind: "redis" | "memory" | "file";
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
  /** Number of mails already sent today; the cap counts sends, not attempts. */
  getMailCount(day: string): Promise<number>;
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
  getNotifyLog(limit: number): Promise<NotifyLogRecord[]>;
  appendNotifyLog(records: NotifyLogRecord[]): Promise<void>;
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
    async getMailCount(day) {
      const value = await redis.get<number>(KEYS.mail(day));
      return typeof value === "number" ? value : Number(value ?? 0);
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
    async getNotifyLog(limit) {
      const rows = await redis.lrange(KEYS.notifyLog, 0, Math.max(0, limit - 1));
      const records: NotifyLogRecord[] = [];
      for (const value of rows) {
        const record = decode<NotifyLogRecord>(value);
        if (record) records.push(record);
      }
      return records;
    },
    async appendNotifyLog(records) {
      if (records.length === 0) return;
      await redis.lpush(KEYS.notifyLog, ...records.map((record) => JSON.stringify(record)));
      await redis.ltrim(KEYS.notifyLog, 0, NOTIFY_LOG_MAX - 1);
      await redis.expire(KEYS.notifyLog, NOTIFY_LOG_TTL_SEC);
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

/** Everything the memory store holds, so it can be snapshotted to disk. */
interface StoreState {
  watchlist: StoredWatchlist | null;
  board: StoredBoard | null;
  tick: TickRecord | null;
  pages: Map<string, StoredPage>;
  signals: Map<string, string>;
  mail: Map<string, number>;
  locks: Map<string, number>;
  journal: Map<string, SignalRecord>;
  archive: Map<string, ArchiveRecord>;
  notifySettings: NotificationSettings;
  entryFirst: Map<string, EntryFirstRecord>;
  notifyLog: NotifyLogRecord[];
}

function emptyState(): StoreState {
  return {
    watchlist: null,
    board: null,
    tick: null,
    pages: new Map(),
    signals: new Map(),
    mail: new Map(),
    locks: new Map(),
    journal: new Map(),
    archive: new Map(),
    notifySettings: { ...DEFAULT_NOTIFICATION_SETTINGS },
    entryFirst: new Map(),
    notifyLog: [],
  };
}

/** Local dev and tests: same contract, state dies with the process. */
export function createMemoryStore(): TickStore {
  return memoryStoreFrom(emptyState());
}

/** The memory store over an explicit state object, so a disk copy can reuse it. */
function memoryStoreFrom(state: StoreState): TickStore {
  // Every mutation goes through `state`, never a copy: createFileStore holds the
  // same object and snapshots it after each write, so local variables here would
  // silently drop updates out of the saved file.
  return {
    kind: "memory",
    async getWatchlist() {
      return state.watchlist;
    },
    async setWatchlist(patch) {
      state.watchlist = patch;
    },
    async getBoard() {
      return state.board;
    },
    async setBoard(next) {
      state.board = { savedAt: Date.now(), board: next };
    },
    async getPage(id) {
      return state.pages.get(id) ?? null;
    },
    async putPages(next) {
      const savedAt = Date.now();
      for (const [id, page] of next) state.pages.set(id, { savedAt, page });
    },
    async getSignalKeys(keys) {
      return new Set(keys.filter((key) => state.signals.has(key)));
    },
    async markSignals(keys, at) {
      for (const key of keys) state.signals.set(key, at);
    },
    async getTick() {
      return state.tick;
    },
    async setTick(record) {
      state.tick = record;
    },
    async incrMailCount(day) {
      const next = (state.mail.get(day) ?? 0) + 1;
      state.mail.set(day, next);
      return next;
    },
    async getMailCount(day) {
      return state.mail.get(day) ?? 0;
    },
    async acquireLock(name, ttlSec) {
      const until = state.locks.get(name) ?? 0;
      if (until > Date.now()) return false;
      state.locks.set(name, Date.now() + ttlSec * 1000);
      return true;
    },
    async releaseLock(name) {
      state.locks.delete(name);
    },
    async getJournal() {
      return [...state.journal.values()].sort((a, b) => b.openedAtMs - a.openedAtMs);
    },
    async upsertJournal(record) {
      state.journal.set(record.key, record);
    },
    async getArchive() {
      return [...state.archive.values()].sort((a, b) => b.closedAtMs - a.closedAtMs);
    },
    async addArchive(record) {
      if (!state.archive.has(record.key)) state.archive.set(record.key, record);
    },
    async getNotifySettings() {
      return { ...state.notifySettings };
    },
    async setNotifySettings(settings) {
      state.notifySettings = { ...settings };
    },
    async getEntryFirst(keys) {
      const found: Record<string, EntryFirstRecord> = {};
      for (const key of keys) {
        const record = state.entryFirst.get(key);
        if (record) found[key] = record;
      }
      return found;
    },
    async markEntryFirst(records) {
      for (const record of records) {
        if (!state.entryFirst.has(record.key)) {
          state.entryFirst.set(record.key, { at: record.at, atMs: record.atMs });
        }
      }
    },
    async getNotifyLog(limit) {
      return state.notifyLog.slice(0, limit);
    },
    async appendNotifyLog(records) {
      if (records.length === 0) return;
      state.notifyLog.unshift(...records);
      if (state.notifyLog.length > NOTIFY_LOG_MAX) state.notifyLog.length = NOTIFY_LOG_MAX;
    },
  };
}

let singleton: TickStore | null = null;

/**
 * SQLite-less local persistence: a JSON snapshot written after every mutation.
 * This is what makes `npm run dev` on a machine that never reboots behave like
 * the hosted build — the signal dedupe keys survive a restart, a `next build`,
 * or an edit that triggers a hot reload.
 *
 * Reads are served from the in-memory state (so they stay synchronous-fast) and
 * every write updates that same object before the debounced snapshot is taken.
 * Writes go through a temp file + rename so a crash mid-write never leaves a
 * truncated snapshot behind. Locks are intentionally NOT restored: a stale
 * in-process lock after a restart would block the next tick.
 */
export function createFileStore(file: string): TickStore {
  const state = loadState(file);
  state.locks.clear();

  let timer: NodeJS.Timeout | null = null;
  let writing: Promise<void> = Promise.resolve();
  let dirty = false;

  function snapshot(): string {
    return JSON.stringify({
      version: 1,
      savedAt: Date.now(),
      watchlist: state.watchlist,
      board: state.board,
      tick: state.tick,
      pages: [...state.pages],
      signals: [...state.signals],
      mail: [...state.mail],
      journal: [...state.journal],
      archive: [...state.archive],
      notifySettings: state.notifySettings,
      entryFirst: [...state.entryFirst],
      notifyLog: state.notifyLog,
    });
  }

  async function flush(): Promise<void> {
    if (!dirty) return writing;
    dirty = false;
    const payload = snapshot();
    writing = writing.then(async () => {
      const tmp = `${file}.tmp`;
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(tmp, payload, "utf8");
      await fs.promises.rename(tmp, file);
    });
    return writing;
  }

  function touch(): void {
    dirty = true;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush().catch((error) => {
        console.warn(`[keyshot] 本地存储写盘失败：${error instanceof Error ? error.message : error}`);
      });
    }, 250);
    timer.unref?.();
  }

  function write(func: (state: StoreState) => void): void {
    func(state);
    touch();
  }

  return {
    kind: "file",
    async getWatchlist() {
      return state.watchlist;
    },
    async setWatchlist(patch) {
      write((st) => {
        st.watchlist = patch;
      });
    },
    async getBoard() {
      return state.board;
    },
    async setBoard(next) {
      write((st) => {
        st.board = { savedAt: Date.now(), board: next };
      });
    },
    async getPage(id) {
      return state.pages.get(id) ?? null;
    },
    async putPages(next) {
      write((st) => {
        const savedAt = Date.now();
        for (const [id, page] of next) st.pages.set(id, { savedAt, page });
      });
    },
    async getSignalKeys(keys) {
      return new Set(keys.filter((key) => state.signals.has(key)));
    },
    async markSignals(keys, at) {
      write((st) => {
        for (const key of keys) st.signals.set(key, at);
      });
    },
    async getTick() {
      return state.tick;
    },
    async setTick(record) {
      write((st) => {
        st.tick = record;
      });
    },
    async incrMailCount(day) {
      let count = 0;
      write((st) => {
        count = (st.mail.get(day) ?? 0) + 1;
        st.mail.set(day, count);
      });
      return count;
    },
    async getMailCount(day) {
      return state.mail.get(day) ?? 0;
    },
    async acquireLock(name, ttlSec) {
      const now = Date.now();
      const until = state.locks.get(name) ?? 0;
      if (until > now) return false;
      write((st) => {
        st.locks.set(name, now + ttlSec * 1000);
      });
      return true;
    },
    async releaseLock(name) {
      write((st) => {
        st.locks.delete(name);
      });
    },
    async getJournal() {
      return [...state.journal.values()].sort((a, b) => b.openedAtMs - a.openedAtMs);
    },
    async upsertJournal(record) {
      write((st) => {
        st.journal.set(record.key, record);
      });
    },
    async getArchive() {
      return [...state.archive.values()].sort((a, b) => b.closedAtMs - a.closedAtMs);
    },
    async addArchive(record) {
      write((st) => {
        if (!st.archive.has(record.key)) st.archive.set(record.key, record);
      });
    },
    async getNotifySettings() {
      return { ...DEFAULT_NOTIFICATION_SETTINGS, ...state.notifySettings };
    },
    async setNotifySettings(settings) {
      write((st) => {
        st.notifySettings = { ...settings };
      });
    },
    async getEntryFirst(keys) {
      const found: Record<string, EntryFirstRecord> = {};
      if (keys.length === 0) return found;
      for (const key of keys) {
        const record = state.entryFirst.get(key);
        if (record) found[key] = record;
      }
      return found;
    },
    async markEntryFirst(records) {
      write((st) => {
        for (const record of records) {
          if (!st.entryFirst.has(record.key)) {
            st.entryFirst.set(record.key, { at: record.at, atMs: record.atMs });
          }
        }
      });
    },
    async getNotifyLog(limit) {
      return state.notifyLog.slice(0, limit);
    },
    async appendNotifyLog(records) {
      if (records.length === 0) return;
      write((st) => {
        st.notifyLog.unshift(...records);
        if (st.notifyLog.length > NOTIFY_LOG_MAX) st.notifyLog.length = NOTIFY_LOG_MAX;
      });
    },
  };

  // A killed process still wants the last few hundred milliseconds of state.
  const flushNow = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    dirty = true;
    void flush();
  };
  process.once("SIGINT", flushNow);
  process.once("SIGTERM", flushNow);
  process.once("beforeExit", flushNow);
}

function loadState(file: string): StoreState {
  const base = emptyState();
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return base;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof StoreState, unknown>> & { version?: number };
    const map = <T>(value: unknown): Map<string, T> => new Map(Array.isArray(value) ? (value as [string, T][]) : []);
    return {
      watchlist: (parsed.watchlist as StoredWatchlist | null) ?? null,
      board: (parsed.board as StoredBoard | null) ?? null,
      tick: (parsed.tick as TickRecord | null) ?? null,
      pages: map<StoredPage>(parsed.pages),
      signals: map<string>(parsed.signals),
      mail: map<number>(parsed.mail),
      locks: new Map(),
      journal: map<SignalRecord>(parsed.journal),
      archive: map<ArchiveRecord>(parsed.archive),
      notifySettings: {
        ...DEFAULT_NOTIFICATION_SETTINGS,
        ...((parsed.notifySettings as NotificationSettings | undefined) ?? {}),
      },
      entryFirst: map<EntryFirstRecord>(parsed.entryFirst),
      notifyLog: Array.isArray(parsed.notifyLog) ? (parsed.notifyLog as NotifyLogRecord[]) : [],
    };
  } catch {
    // A corrupt snapshot must not stop the scanner; start clean and say so.
    console.warn(`[keyshot] ${file} 不是合法 JSON，按空状态启动`);
    return base;
  }
}

/**
 * Dev has one Node process but Next bundles each route separately, so a plain
 * module singleton is not shared between /api/cron/tick and the pages. Hanging
 * the store off globalThis makes `npm run dev` behave like one server.
 * In production each serverless instance still has its own copy, which is why
 * Upstash (or another shared store) is required there.
 */
function sharedStore(factory: () => TickStore): TickStore {
  const box = globalThis as typeof globalThis & { __keyshotMemoryStore?: TickStore };
  box.__keyshotMemoryStore ??= factory();
  return box.__keyshotMemoryStore;
}

/**
 * Priority: Upstash (shared, survives everything) → local JSON snapshot
 * (KS_STORE_FILE, so a dev machine keeps its dedupe keys across restarts) →
 * plain memory (tests). The tick endpoint reports which one is active.
 */
export function createStore(): TickStore {
  if (singleton) return singleton;
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  const file = process.env.KS_STORE_FILE?.trim();
  if (url && token) {
    singleton = createUpstashStore(new Redis({ url, token }));
  } else if (file) {
    singleton = sharedStore(() => createFileStore(file));
    console.info(`[keyshot] 本地文件存储：${file}`);
  } else {
    console.warn("[keyshot] 没有配置 Upstash Redis，后台缓存和邮件去重退化为进程内存储");
    singleton = sharedStore(() => createMemoryStore());
  }
  return singleton;
}
