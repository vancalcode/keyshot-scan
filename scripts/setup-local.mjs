#!/usr/bin/env node
/**
 * One-shot local setup: write .env.local with a generated CRON_SECRET, point
 * the file store and the app base URL at this machine, and leave the mail /
 * WeCom slots empty for the user to paste into.
 *
 * Safe to re-run: existing values in .env.local are kept, only missing keys are
 * filled in, so a second run never rotates the secret out from under a running
 * tick process.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const target = path.join(ROOT, ".env.local");

function parse(text) {
  const out = new Map();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    out.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return out;
}

const existing = fs.existsSync(target) ? parse(fs.readFileSync(target, "utf8")) : new Map();

const defaults = [
  ["CRON_SECRET", () => crypto.randomBytes(24).toString("hex")],
  ["KS_STORE_FILE", () => path.join(ROOT, ".data", "store.json")],
  ["LOCAL_BASE_URL", () => "http://127.0.0.1:3000"],
  ["APP_BASE_URL", () => "http://localhost:3000"],
  ["CRON_DEBUG", () => "1"],
  ["SMTP_HOST", () => "smtp.163.com"],
  ["SMTP_PORT", () => "465"],
  ["SMTP_USER", () => ""],
  ["SMTP_PASS", () => ""],
  ["MAIL_FROM", () => ""],
  ["MAIL_TO", () => ""],
  ["MAIL_MAX_PER_DAY", () => "40"],
  ["WECOM_WEBHOOK", () => ""],
];

const added = [];
for (const [key, make] of defaults) {
  if (!existing.has(key)) {
    existing.set(key, make());
    added.push(key);
  }
}

const header = [
  "# 本机运行 keyshot 扫描台的环境变量。由 npm run setup:local 生成。",
  "# SMTP_PASS 是 163 的「客户端授权码」，不是登录密码。",
  "# WECOM_WEBHOOK 填企业微信群机器人的 https://qyapi.weixin.qq.com/... 完整地址。",
  "# 服务端也兼容 WECOM_WEBHOOK_URL（两者都填时优先后者）。",
  "",
].join("\n");

const body = [...existing.entries()].map(([key, value]) => `${key}=${value}`).join("\n");
fs.writeFileSync(target, `${header}${body}\n`, "utf8");
fs.chmodSync(target, 0o600);

fs.mkdirSync(path.join(ROOT, ".data"), { recursive: true });

console.log(`已写入 ${target}`);
console.log(added.length > 0 ? `新增：${added.join(", ")}` : "所有键都已存在，内容未改动");
console.log(`CRON_SECRET=${existing.get("CRON_SECRET")}`);
