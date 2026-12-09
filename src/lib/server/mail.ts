import nodemailer, { type Transporter } from "nodemailer";
import { trimPrice } from "../format";
import type { InstrumentPageData } from "../market/present";
import type { SignalOutcome } from "../types";
import { formatShanghai, shanghaiToUtcMs } from "../time";
import type { SignalRecord } from "./store";

export interface MailResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export interface MailContent {
  subject: string;
  text: string;
  html: string;
}

const DEFAULT_BASE_URL = "https://keyshot-scan.vercel.app";

function baseUrl(): string {
  return (process.env.APP_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export function mailConfigured(): boolean {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
}

export function mailMaxPerDay(): number {
  const parsed = Number(process.env.MAIL_MAX_PER_DAY ?? 40);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 40;
}

let transport: Transporter | null = null;

function getTransport(): Transporter {
  if (transport) return transport;
  const port = Number(process.env.SMTP_PORT ?? 465);
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? "smtp.163.com",
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER ?? "", pass: process.env.SMTP_PASS ?? "" },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return transport;
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    const map: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return map[char] ?? char;
  });
}

function price(value: number | undefined | null): string {
  return value == null || !Number.isFinite(value) ? "—" : trimPrice(value);
}

export function pageUrl(id: string, contract: string): string {
  return `${baseUrl()}/instruments/${encodeURIComponent(id)}?contract=${encodeURIComponent(contract)}`;
}

export interface Line {
  label: string;
  value: string;
}

/**
 * Two notification stages, both deduped per signal key:
 * - 硬信号: the signal candle closed and the setup just landed on the hard board.
 *   The next bar has not closed yet, so there is no entry price to trade.
 * - 入场确认: the next close held the signal candle's close, so the setup is
 *   tradable and carries that close as its entry.
 */
export type NotifyKind = "硬信号" | "入场确认";

export const KIND_SUBJECT: Record<NotifyKind, string> = {
  硬信号: "硬信号",
  入场确认: "入场确认",
};

const KIND_HINT: Record<NotifyKind, string> = {
  硬信号: "信号 K 刚收盘，下一根还没确认；同一根信号 K 的硬信号只提醒一次。",
  入场确认: "下一根收盘没破信号 K 收盘，可以入场；同一根信号 K 的首次入场只提醒一次。",
};

export function detailLines(page: InstrumentPageData, now: Date = new Date()): Line[] {
  const signal = page.live.signal;
  const lines: Line[] = [];
  lines.push({ label: "合约", value: `${page.contract} · ${page.venueLabel}` });
  if (signal) {
    const tf = signal.eqTf;
    lines.push({ label: "等点", value: `${price(signal.eqPrice)}（${tf}）` });
    if (signal.sweepExtreme != null) {
      lines.push({
        label: "清扫",
        value: `${price(signal.sweepExtreme)}${signal.sweepTime ? `（${signal.sweepTime}）` : ""}`,
      });
    }
    if (signal.signalTime) {
      const ohlc = signal.signalOhlc;
      lines.push({
        label: "信号 K",
        value: ohlc
          ? `${signal.signalTime} · O${price(ohlc[0])} H${price(ohlc[1])} L${price(ohlc[2])} C${price(ohlc[3])}`
          : signal.signalTime,
      });
    }
    // On the hard board the setup is not tradable yet: the entry and the
    // first-seen clock only exist once the next close confirms.
    if (signal.entry != null) {
      const when = signal.entryTime ? `（${signal.entryTime}${signal.entryTf ? ` · ${signal.entryTf}` : ""}）` : "";
      lines.push({ label: "入场", value: `${price(signal.entry)}${when}` });
    }
    if (signal.entryFirstAt) lines.push({ label: "扫描台首次识别", value: signal.entryFirstAt });
    if (signal.signalTime) {
      const ageMs = now.getTime() - shanghaiToUtcMs(signal.signalTime);
      if (Number.isFinite(ageMs) && ageMs > 3_600_000) {
        lines.push({ label: "信号已过去", value: `${Math.round(ageMs / 3_600_000)} 小时（可能已错过）` });
      }
    }
    lines.push({ label: "止损", value: price(signal.stop) });
    if (signal.targets.length > 0) {
      lines.push({
        label: "目标",
        value: signal.targets
          .map((target) => `${price(target.price)}${target.kind === "planned" ? "（计划位）" : "（对侧流动性）"}`)
          .join(" · "),
      });
    }
    if (signal.invalidate) lines.push({ label: "作废", value: signal.invalidate });
  }
  lines.push({ label: "最新价", value: page.live.lastLabel });
  if (page.live.summary) lines.push({ label: "说明", value: page.live.summary });
  return lines;
}

export function buildSignalMail(
  pages: InstrumentPageData[],
  now: Date,
  kind: NotifyKind = "硬信号",
): MailContent {
  const first = pages[0];
  // The two stages share one mail template but must be distinguishable at a
  // glance in an inbox, so the subject carries a tagged prefix and the body
  // spells out what the stage means.
  const subject =
    pages.length === 1
      ? `[Keyshot] ${KIND_SUBJECT[kind]} · ${first.symbol} ${first.live.sideLabel} · ${formatShanghai(now, false).slice(5)}`
      : `[Keyshot] ${KIND_SUBJECT[kind]} ${pages.length} 条 · ${formatShanghai(now, false).slice(5)}`;
  const textLines: string[] = [
    `流动性扫描台 · ${KIND_SUBJECT[kind]}提醒（${formatShanghai(now, false)} 上海）`,
    KIND_HINT[kind],
    "",
  ];
  const htmlBlocks: string[] = [
    `<p style="margin:0 0 4px;font-size:15px;font-weight:600">${esc(KIND_SUBJECT[kind])} · 提醒</p>`,
    `<p style="margin:0 0 12px;color:#666;font-size:12px">扫描时间 ${esc(formatShanghai(now, false))}（上海）· ${esc(KIND_HINT[kind])}</p>`,
  ];
  pages.forEach((page, index) => {
    const link = pageUrl(page.id, page.contract);
    const heading = `${index + 1}) ${page.symbol} ${page.live.sideLabel} · ${page.live.layer}`;
    textLines.push(heading);
    for (const line of detailLines(page, now)) textLines.push(`   ${line.label}：${line.value}`);
    textLines.push(`   链接：${link}`, "");
    const rows = detailLines(page, now)
      .map(
        (line) =>
          `<tr><td style="padding:2px 10px 2px 0;color:#777;vertical-align:top">${esc(line.label)}</td><td style="padding:2px 0">${esc(line.value)}</td></tr>`,
      )
      .join("");
    htmlBlocks.push(
      `<div style="margin:0 0 14px;padding:12px 14px;border:1px solid #e6e0d6;border-radius:8px">` +
        `<p style="margin:0 0 6px;font-size:14px;font-weight:600">${esc(heading)}</p>` +
        `<table style="border-collapse:collapse;font-size:12px;line-height:18px">${rows}</table>` +
        `<p style="margin:8px 0 0;font-size:12px"><a href="${esc(link)}" style="color:#1b6647">打开 K 线</a></p>` +
        `</div>`,
    );
  });
  textLines.push("个人研究记录，不是下单指令；价格以你的交易终端为准。");
  htmlBlocks.push(`<p style="margin:0;color:#777;font-size:11px">个人研究记录，不是下单指令；价格以你的交易终端为准。</p>`);
  return {
    subject,
    text: textLines.join("\n"),
    html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#1b1815">${htmlBlocks.join("")}</div>`,
  };
}

function recipients(): { from: string; to: string } {
  const user = process.env.SMTP_USER ?? "";
  return {
    from: process.env.MAIL_FROM ?? user,
    to: process.env.MAIL_TO ?? user,
  };
}

export async function sendSignalMail(
  pages: InstrumentPageData[],
  now = new Date(),
  kind: NotifyKind = "硬信号",
): Promise<MailResult> {
  if (pages.length === 0) return { ok: true };
  if (!mailConfigured()) return { ok: false, error: "没有配置 SMTP_USER / SMTP_PASS" };
  const content = buildSignalMail(pages, now, kind);
  try {
    const info = await getTransport().sendMail({ ...recipients(), subject: content.subject, text: content.text, html: content.html });
    return { ok: true, messageId: info.messageId };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "邮件发送失败" };
  }
}

const OUTCOME_LABEL: Record<SignalOutcome, string> = {
  stopped: "打到止损",
  invalidated: "收盘作废",
  target: "到达目标",
  broken: "真破位",
  demoted: "降级",
};

export function buildSignalClosedMail(records: SignalRecord[], now: Date): MailContent {
  const first = records[0];
  const subject =
    records.length === 1
      ? `[Keyshot] 信号结束 · ${first.symbol} ${first.side} · ${OUTCOME_LABEL[first.outcome ?? "demoted"]}`
      : `[Keyshot] 信号结束 ${records.length} 条 · ${formatShanghai(now, false).slice(5)}`;
  const textLines = [`流动性扫描台 · 信号结束（${formatShanghai(now, false)} 上海）`, ""];
  const htmlBlocks = [`<p style="margin:0 0 12px;color:#666;font-size:12px">信号结束 · ${esc(formatShanghai(now, false))}（上海）</p>`];
  records.forEach((record, index) => {
    const lines: { label: string; value: string }[] = [];
    lines.push({ label: "合约", value: `${record.contract} · ${record.side}` });
    if (record.entry != null) lines.push({ label: "入场", value: price(record.entry) });
    if (record.stop != null) lines.push({ label: "止损", value: price(record.stop) });
    if (record.targets.length > 0) lines.push({ label: "目标", value: record.targets.map((target) => price(target.price)).join(" · ") });
    lines.push({ label: "开仓", value: record.openedAt });
    lines.push({ label: "结束", value: record.closedAt ?? "—" });
    lines.push({ label: "结果", value: OUTCOME_LABEL[record.outcome ?? "demoted"] });
    if (record.note) lines.push({ label: "说明", value: record.note });
    const heading = `${index + 1}) ${record.symbol} ${record.side} · ${OUTCOME_LABEL[record.outcome ?? "demoted"]}`;
    textLines.push(heading);
    for (const line of lines) textLines.push(`   ${line.label}：${line.value}`);
    textLines.push("");
    const rows = lines
      .map(
        (line) =>
          `<tr><td style="padding:2px 10px 2px 0;color:#777;vertical-align:top">${esc(line.label)}</td><td style="padding:2px 0">${esc(line.value)}</td></tr>`,
      )
      .join("");
    htmlBlocks.push(
      `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #e6e0d6;border-radius:8px">` +
        `<p style="margin:0 0 6px;font-size:14px;font-weight:600">${esc(heading)}</p>` +
        `<table style="border-collapse:collapse;font-size:12px;line-height:18px">${rows}</table>` +
        `</div>`,
    );
  });
  textLines.push("个人研究记录，不是下单指令；价格以你的交易终端为准。");
  htmlBlocks.push(`<p style="margin:0;color:#777;font-size:11px">个人研究记录，不是下单指令；价格以你的交易终端为准。</p>`);
  return {
    subject,
    text: textLines.join("\n"),
    html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#1b1815">${htmlBlocks.join("")}</div>`,
  };
}

export async function sendSignalClosedMail(records: SignalRecord[], now = new Date()): Promise<MailResult> {
  if (records.length === 0) return { ok: true };
  if (!mailConfigured()) return { ok: false, error: "没有配置 SMTP_USER / SMTP_PASS" };
  const content = buildSignalClosedMail(records, now);
  try {
    const info = await getTransport().sendMail({ ...recipients(), subject: content.subject, text: content.text, html: content.html });
    return { ok: true, messageId: info.messageId };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "邮件发送失败" };
  }
}

export async function sendTestMail(now = new Date()): Promise<MailResult> {
  if (!mailConfigured()) return { ok: false, error: "没有配置 SMTP_USER / SMTP_PASS" };
  try {
    const info = await getTransport().sendMail({
      ...recipients(),
      subject: `[Keyshot] 测试邮件 · ${formatShanghai(now, false)}`,
      text: `这是一封测试邮件。收到它说明 163 SMTP、授权码和收件人都配好了。\n\n${formatShanghai(now, false)}（上海）`,
      html: `<p>这是一封测试邮件。收到它说明 163 SMTP、授权码和收件人都配好了。</p><p style="color:#777;font-size:12px">${esc(formatShanghai(now, false))}（上海）</p>`,
    });
    return { ok: true, messageId: info.messageId };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "邮件发送失败" };
  }
}
