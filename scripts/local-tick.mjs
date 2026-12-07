#!/usr/bin/env node
/**
 * Local background scanner.
 *
 * The hosted build relies on an external scheduler to hit /api/cron/tick. When
 * the workbench runs on this machine instead, nothing drives that endpoint, so
 * the board never updates and no notification ever fires. This script is that
 * missing scheduler: one long-lived Node process that pings the tick endpoint
 * on a fixed interval, prints a one-line summary, and keeps going through
 * individual failures instead of dying on the first non-2xx.
 *
 * Usage:
 *   node scripts/local-tick.mjs                 # every 5 minutes, forever
 *   node scripts/local-tick.mjs --once          # single pass, for a smoke test
 *   node scripts/local-tick.mjs --every 60      # every 60 seconds
 *   node scripts/local-tick.mjs --at 2026-12-07T23:00:00+08:00   # replay a bar
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

function readEnvFile(file) {
  const out = {};
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

// .env.local wins over .env, same precedence Next uses. The process env wins
// over both, so `CRON_SECRET=... node scripts/local-tick.mjs` still works.
const fromFiles = {
  ...readEnvFile(path.join(ROOT, ".env")),
  ...readEnvFile(path.join(ROOT, ".env.local")),
};
const env = { ...fromFiles, ...process.env };

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith("--") ? next : true;
}

const secret = env.CRON_SECRET;
if (!secret) {
  console.error("[tick] 没有 CRON_SECRET。先在 .env.local 里设置，或执行 npm run setup:local。");
  process.exit(1);
}

const base = (env.LOCAL_BASE_URL || `http://127.0.0.1:${env.PORT || 3000}`).replace(/\/$/, "");
const everySeconds = Math.max(30, Number(arg("every", 300)) || 300);
const at = typeof arg("at", null) === "string" ? arg("at", null) : null;
const once = process.argv.includes("--once") || Boolean(at);
const logFile = process.env.LOCAL_TICK_LOG || path.join(ROOT, ".data", "tick.log");

const MAX_LOG_BYTES = 2 * 1024 * 1024;

function log(line) {
  const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  const text = `${stamp} ${line}`;
  console.log(text);
  try {
    if (fs.statSync(logFile).size > MAX_LOG_BYTES) {
      fs.renameSync(logFile, `${logFile}.1`);
    }
  } catch {
    // No log file yet, nothing to rotate.
  }
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `${text}\n`);
  } catch {
    // Logging must never take the scanner down.
  }
}

/** Successive failures back off to 15 minutes instead of hammering a dead server. */
let failures = 0;

async function pass() {
  const url = new URL(`${base}/api/cron/tick`);
  if (at) {
    url.searchParams.set("at", at);
  }
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(240_000),
    });
  } catch (error) {
    failures += 1;
    const reason = error instanceof Error ? error.message : String(error);
    log(`[tick] 连不上 ${base}（${reason}）—— dev 服务起了吗？`);
    return false;
  }
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  let body;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    failures += 1;
    const detail = body?.error ?? `HTTP ${response.status}`;
    log(`[tick] 失败 ${response.status}：${detail}`);
    return false;
  }
  failures = 0;
  const parts = [
    `组=${(body.groups ?? []).join("/") || "无"}`,
    `扫=${body.scanned ?? 0}`,
    `硬信号=${body.hardSignals ?? body.hard ?? 0}`,
    `入场=${body.entries ?? 0}`,
    `新推=${body.notified ?? 0}`,
    `邮件=${body.mailed ?? 0}`,
    `平仓=${body.closed ?? 0}`,
  ];
  if (body.skipped) parts.push(`跳过=${body.skipped}`);
  if (body.partial) parts.push("部分完成");
  log(`[tick] ok ${elapsed}s ${parts.join(" ")}`);
  for (const error of body.errors ?? []) log(`[tick]   ! ${error}`);
  return true;
}

function schedule() {
  // Back off after a failure: 1×, 2×, 3×… capped at 15 minutes.
  const wait = failures > 0 ? Math.min(everySeconds * failures, 900) : everySeconds;
  const timer = setTimeout(async () => {
    await pass();
    schedule();
  }, wait * 1000);
  timer.unref?.();
  return timer;
}

log(`[tick] 目标 ${base} · 间隔 ${everySeconds}s · 日志 ${logFile}`);
if (once) {
  const ok = await pass();
  process.exit(ok ? 0 : 1);
} else {
  await pass();
  schedule();
  // Keep the event loop alive even though the timer is unref'd.
  setInterval(() => {}, 1 << 30);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      log("[tick] 收到退出信号，停止扫描");
      process.exit(0);
    });
  }
}
