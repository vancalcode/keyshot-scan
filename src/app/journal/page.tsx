import Link from "next/link";
import { trimPrice } from "@/lib/format";
import { createStore } from "@/lib/server/store";
import type { SignalOutcome } from "@/lib/types";

export const dynamic = "force-dynamic";

const OUTCOME_LABEL: Record<SignalOutcome, string> = {
  stopped: "打到止损",
  invalidated: "收盘作废",
  target: "到达目标",
  broken: "真破位",
  demoted: "降级",
};

function price(value: number | undefined | null): string {
  return value == null || !Number.isFinite(value) ? "—" : trimPrice(value);
}

export default async function JournalPage() {
  const store = createStore();
  const entries = await store.getJournal().catch(() => []);
  const active = entries.filter((entry) => entry.status === "active");
  const closed = entries.filter((entry) => entry.status === "closed");
  const notifyLog = await store.getNotifyLog(100).catch(() => []);

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-bg">
        <div className="mx-auto flex max-w-[1560px] items-end justify-between gap-6 px-5 py-4">
          <div>
            <Link href="/" className="inline-flex items-center gap-1 text-[12px] text-muted transition-colors hover:text-ink">
              ← 返回扫描台
            </Link>
            <h1 className="mt-1.5 text-[1.4rem] font-semibold leading-tight">信号复盘</h1>
            <p className="mt-1 text-[12px] text-muted">后台扫描把每个硬信号的进场、止损、目标和最终结局记在这里，方便回看和调参数。</p>
          </div>
          <div className="flex shrink-0 gap-2 text-[12px] text-muted">
            <span>进行中 {active.length}</span>
            <span>已结束 {closed.length}</span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1560px] px-5 pb-10 pt-5">
        <section>
          <h2 className="mb-2 border-b border-line pb-1.5 text-[13px] font-semibold text-ink">进行中</h2>
          {active.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line/70 px-3 py-5 text-center text-[12px] text-muted">没有进行中的硬信号。</p>
          ) : (
            <div className="quiet-scroll overflow-x-auto">
              <table className="w-full min-w-[860px] text-[12.5px]">
                <thead>
                  <tr className="text-left text-[11px] text-muted">
                    <th className="px-2 py-1.5">品种</th>
                    <th className="px-2 py-1.5">方向</th>
                    <th className="px-2 py-1.5">入场</th>
                    <th className="px-2 py-1.5">止损</th>
                    <th className="px-2 py-1.5">目标</th>
                    <th className="px-2 py-1.5">开仓</th>
                    <th className="px-2 py-1.5">分数</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {active.map((entry) => (
                    <tr key={entry.key}>
                      <td className="px-2 py-2">
                        <Link href={`/instruments/${entry.id}?contract=${encodeURIComponent(entry.contract)}`} className="font-medium text-ink hover:text-up">
                          {entry.symbol}
                        </Link>
                        <span className="ml-1.5 text-[11px] text-muted">{entry.contract}</span>
                      </td>
                      <td className={`px-2 py-2 ${entry.side === "long" ? "text-up" : "text-down"}`}>{entry.side === "long" ? "多" : "空"}</td>
                      <td className="num px-2 py-2">{price(entry.entry)}</td>
                      <td className="num px-2 py-2">{price(entry.stop)}</td>
                      <td className="num px-2 py-2">{entry.targets.length > 0 ? entry.targets.map((target) => price(target.price)).join(" · ") : "—"}</td>
                      <td className="num px-2 py-2">{entry.openedAt}</td>
                      <td className="num px-2 py-2 text-cand">{entry.score}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="mt-8">
          <h2 className="mb-2 border-b border-line pb-1.5 text-[13px] font-semibold text-ink">已结束</h2>
          {closed.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line/70 px-3 py-5 text-center text-[12px] text-muted">还没有结束的信号。</p>
          ) : (
            <div className="quiet-scroll overflow-x-auto">
              <table className="w-full min-w-[1000px] text-[12.5px]">
                <thead>
                  <tr className="text-left text-[11px] text-muted">
                    <th className="px-2 py-1.5">品种</th>
                    <th className="px-2 py-1.5">方向</th>
                    <th className="px-2 py-1.5">入场</th>
                    <th className="px-2 py-1.5">止损</th>
                    <th className="px-2 py-1.5">目标</th>
                    <th className="px-2 py-1.5">开仓</th>
                    <th className="px-2 py-1.5">结束</th>
                    <th className="px-2 py-1.5">结果</th>
                    <th className="px-2 py-1.5">分数</th>
                    <th className="px-2 py-1.5">说明</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {closed.map((entry) => (
                    <tr key={entry.key}>
                      <td className="px-2 py-2">
                        <Link href={`/instruments/${entry.id}?contract=${encodeURIComponent(entry.contract)}`} className="font-medium text-ink hover:text-up">
                          {entry.symbol}
                        </Link>
                        <span className="ml-1.5 text-[11px] text-muted">{entry.contract}</span>
                      </td>
                      <td className={`px-2 py-2 ${entry.side === "long" ? "text-up" : "text-down"}`}>{entry.side === "long" ? "多" : "空"}</td>
                      <td className="num px-2 py-2">{price(entry.entry)}</td>
                      <td className="num px-2 py-2">{price(entry.stop)}</td>
                      <td className="num px-2 py-2">{entry.targets.length > 0 ? entry.targets.map((target) => price(target.price)).join(" · ") : "—"}</td>
                      <td className="num px-2 py-2">{entry.openedAt}</td>
                      <td className="num px-2 py-2">{entry.closedAt ?? "—"}</td>
                      <td className="px-2 py-2">
                        <span className={`rounded px-1.5 py-0.5 text-[11px] ${entry.outcome === "target" ? "bg-down/10 text-down" : "bg-cand/10 text-cand"}`}>
                          {entry.outcome ? OUTCOME_LABEL[entry.outcome] : "—"}
                        </span>
                      </td>
                      <td className="num px-2 py-2 text-cand">{entry.score}</td>
                      <td className="max-w-[320px] px-2 py-2 text-[11px] leading-4 text-muted">{entry.note ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="mt-8">
          <h2 className="mb-2 border-b border-line pb-1.5 text-[13px] font-semibold text-ink">通知记录</h2>
          {notifyLog.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line/70 px-3 py-5 text-center text-[12px] text-muted">
              还没有通知记录。后台每轮扫描会把「已发 / 过期未发 / 失败」记在这里。
            </p>
          ) : (
            <div className="quiet-scroll overflow-x-auto">
              <table className="w-full min-w-[980px] text-[12.5px]">
                <thead>
                  <tr className="text-left text-[11px] text-muted">
                    <th className="px-2 py-1.5">时间</th>
                    <th className="px-2 py-1.5">阶段</th>
                    <th className="px-2 py-1.5">品种</th>
                    <th className="px-2 py-1.5">方向</th>
                    <th className="px-2 py-1.5">信号 K</th>
                    <th className="px-2 py-1.5">入场 K</th>
                    <th className="px-2 py-1.5">结果</th>
                    <th className="px-2 py-1.5">说明</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {notifyLog.map((item, index) => (
                    <tr key={`${item.atMs}-${item.key}-${index}`}>
                      <td className="num px-2 py-2">{item.at}</td>
                      <td className="px-2 py-2">{item.kind}</td>
                      <td className="px-2 py-2">
                        {item.symbol}
                        <span className="ml-1.5 text-[11px] text-muted">{item.contract}</span>
                      </td>
                      <td className="px-2 py-2">{item.side}</td>
                      <td className="num px-2 py-2 text-[11px]">{item.signalTime ?? "—"}</td>
                      <td className="num px-2 py-2 text-[11px]">{item.entryTime ?? "—"}</td>
                      <td className="px-2 py-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] ${
                            item.action === "sent"
                              ? "bg-down/10 text-down"
                              : item.action === "stale"
                                ? "bg-cand/10 text-cand"
                                : "bg-up/10 text-up"
                          }`}
                        >
                          {item.action === "sent" ? "已发" : item.action === "stale" ? "过期未发" : "失败"}
                        </span>
                      </td>
                      <td className="max-w-[340px] px-2 py-2 text-[11px] leading-4 text-muted">{item.error ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
