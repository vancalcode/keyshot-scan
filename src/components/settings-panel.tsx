"use client";

import { useCallback, useEffect, useState } from "react";

interface SettingsView {
  email: boolean;
  wecom: boolean;
  /** Also notify when a signal first lands on the hard board. */
  hardSignal: boolean;
  /** Masked; the server never sends the full webhook key to the browser. */
  wecomWebhook: string;
  emailConfigured: boolean;
  wecomConfigured: boolean;
  envWebhookConfigured: boolean;
  /** redis/file persist across restarts; memory does not. */
  store?: "redis" | "memory" | "file";
}

interface Draft {
  email: boolean;
  wecom: boolean;
  hardSignal: boolean;
  wecomWebhook: string;
}

function draftOf(payload: SettingsView): Draft {
  return {
    email: payload.email,
    wecom: payload.wecom,
    // Old saved settings predate the stage; the server reads a missing flag as on.
    hardSignal: payload.hardSignal ?? true,
    wecomWebhook: payload.wecomWebhook,
  };
}

export function SettingsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [config, setConfig] = useState<
    Pick<SettingsView, "emailConfigured" | "wecomConfigured" | "envWebhookConfigured" | "store">
  >({
    emailConfigured: false,
    wecomConfigured: false,
    envWebhookConfigured: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    void (async () => {
      try {
        const response = await fetch("/api/settings", { cache: "no-store" });
        if (!response.ok) throw new Error("设置没有读到");
        const payload = (await response.json()) as SettingsView;
        if (!cancelled) {
          setDraft(draftOf(payload));
          setConfig({
            emailConfigured: payload.emailConfigured,
            wecomConfigured: payload.wecomConfigured,
            envWebhookConfigured: payload.envWebhookConfigured,
            store: payload.store,
          });
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "设置没有读到");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const save = useCallback(
    async (next: Draft) => {
      setSaving(true);
      setError(null);
      try {
        const response = await fetch("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        });
        const payload = (await response.json()) as SettingsView & { error?: string };
        if (!response.ok) throw new Error(payload.error ?? "设置没有保存");
        setDraft(draftOf(payload));
        setConfig({
          emailConfigured: payload.emailConfigured,
          wecomConfigured: payload.wecomConfigured,
          envWebhookConfigured: payload.envWebhookConfigured,
          store: payload.store,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "设置没有保存");
      } finally {
        setSaving(false);
      }
    },
    [],
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/35 px-4 py-10" onMouseDown={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        className="w-full max-w-[520px] rounded-xl border border-line bg-bg p-5 shadow-xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-line pb-3">
          <div>
            <h2 className="text-[15px] font-semibold">设置</h2>
            <p className="mt-0.5 text-[12px] text-muted">通知方式保存在服务端，后台扫描按这里的开关发送。</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭设置" className="rounded-md px-2 py-1 text-[18px] leading-none text-muted hover:text-ink">
            ×
          </button>
        </header>

        {!draft ? (
          <p className="py-6 text-center text-[13px] text-muted">{error ?? "正在读取设置…"}</p>
        ) : (
          <div className="mt-4 space-y-5">
            {config.store === "memory" ? (
              <p className="rounded-lg border border-cand/40 bg-cand/5 px-3 py-2 text-[11px] leading-4 text-cand">
                当前实例用内存存储：刷新页面没问题，但重启服务或重新部署后，这里保存的 webhook 和开关会丢。
                生产环境请配 Upstash，或把 webhook 写进服务器环境变量 WECOM_WEBHOOK。
              </p>
            ) : config.store === "file" ? (
              <p className="text-[11px] leading-4 text-muted">设置已落盘到本机 .data/store.json，刷新或重启不会丢。</p>
            ) : null}
            <div>
              <h3 className="mb-2 text-[12px] font-semibold tracking-wide text-muted">通知</h3>
              <div className="divide-y divide-line-soft rounded-lg border border-line bg-paper">
                <Toggle
                  label="邮件"
                  note={config.emailConfigured ? "SMTP 已配置" : "未配置 SMTP_USER / SMTP_PASS，打开也发不出去"}
                  checked={draft.email}
                  disabled={saving}
                  onChange={() => void save({ ...draft, email: !draft.email })}
                />
                <Toggle
                  label="企业微信"
                  note={
                    config.wecomConfigured
                      ? "群机器人 webhook 已配置"
                      : config.envWebhookConfigured
                        ? "环境变量已配置"
                        : "未配置 webhook，打开也发不出去"
                  }
                  checked={draft.wecom}
                  disabled={saving}
                  onChange={() => void save({ ...draft, wecom: !draft.wecom })}
                />
              </div>
              <p className="mt-2 text-[11px] leading-5 text-muted">
                上面两个是「用哪个渠道发」。信号第一次进入【入场】栏时按选中的渠道提醒，同一根信号 K 只提醒一次；信号结束邮件同样受「邮件」开关控制。
              </p>
            </div>

            <div>
              <h3 className="mb-2 text-[12px] font-semibold tracking-wide text-muted">提醒阶段</h3>
              <div className="divide-y divide-line-soft rounded-lg border border-line bg-paper">
                <Toggle
                  label="硬信号也提醒"
                  note={
                    draft.hardSignal
                      ? "信号 K 刚收盘就发一条（标题「硬信号 · 等下一根确认」），入场时再发一条"
                      : "只在第一次进入【入场】栏时发（标题「入场确认 · 可入场」）"
                  }
                  checked={draft.hardSignal}
                  disabled={saving}
                  onChange={() => void save({ ...draft, hardSignal: !draft.hardSignal })}
                />
              </div>
              <p className="mt-2 text-[11px] leading-5 text-muted">
                两个阶段各自去重：同一根信号 K 最多两条消息，先「硬信号」后「入场确认」。关掉这一项就只有入场那一条。
              </p>
            </div>

            <div>
              <label className="text-[12px] text-muted" htmlFor="wecom-webhook">
                企业微信机器人 webhook
              </label>
              <input
                id="wecom-webhook"
                type="text"
                value={draft.wecomWebhook}
                onChange={(event) => setDraft({ ...draft, wecomWebhook: event.target.value })}
                placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…"
                className="mt-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 font-mono text-[12px] text-ink outline-none transition-colors focus:border-muted/60"
              />
              <div className="mt-2 flex items-center gap-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void save(draft)}
                  className="rounded-lg bg-ink px-3 py-1.5 text-[12px] font-medium text-paper transition-opacity hover:opacity-85 disabled:opacity-50"
                >
                  {saving ? "保存中…" : "保存 webhook"}
                </button>
                {config.envWebhookConfigured ? (
                  <span className="text-[11px] text-muted">留空即用服务器的 WECOM_WEBHOOK（也支持 WECOM_WEBHOOK_URL）</span>
                ) : null}
              </div>
              <p className="mt-2 text-[11px] leading-5 text-muted">只接受 qyapi.weixin.qq.com 的群机器人地址；已保存的 key 以掩码显示，留空表示沿用已保存的值。</p>
            </div>

            {error ? <p className="text-[12px] text-up">{error}</p> : null}
          </div>
        )}
      </section>
    </div>
  );
}

function Toggle({
  label,
  note,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  note: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2.5">
      <div className="min-w-0">
        <p className="text-[13px] font-medium">{label}</p>
        <p className="mt-0.5 text-[11px] leading-4 text-muted">{note}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={onChange}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${checked ? "bg-ink" : "bg-line"}`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-paper shadow transition-all ${checked ? "left-[22px]" : "left-0.5"}`}
        />
      </button>
    </div>
  );
}
