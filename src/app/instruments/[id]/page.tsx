import Link from "next/link";
import { notFound } from "next/navigation";
import { ChartDesk } from "@/components/chart-desk";
import { COLUMN_LABEL, columnTone } from "@/lib/format";
import { loadInstrumentPage } from "@/lib/market/present";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function InstrumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ contract?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const data = await loadInstrumentPage(id, query.contract);
  if (!data) notFound();

  return (
    <div className="min-h-screen">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-end justify-between gap-3 px-5 py-4">
          <div>
            <Link href="/" className="text-xs text-muted">
              返回扫描台
            </Link>
            <h1 className="mt-1 text-2xl font-semibold">
              {data.symbol}
              <span className="ml-2 text-base font-normal text-muted">{data.contract}</span>
            </h1>
            <p className="mt-1 text-sm text-muted">
              {data.venueLabel}
              {data.priorityNote ? ` · ${data.priorityNote}` : ""}
            </p>
          </div>
          <p className="text-sm text-muted">最新 {data.live.lastLabel}</p>
        </div>
      </header>
      <main className="mx-auto grid max-w-[1440px] gap-6 px-5 py-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <ChartDesk
          candles={data.candles}
          levels={data.levels}
          initialTf={data.initialTf}
          timeframes={data.timeframes}
          fetchedAt={data.fetchedAt}
          sourceNote={data.live.sourceNote}
        />
        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <section className="rounded-xl border border-line bg-paper p-4">
            <p className="text-xs text-muted">12-05 快照</p>
            <h2 className={`mt-1 text-lg font-semibold ${columnTone(data.snapshot.column)}`}>
              {COLUMN_LABEL[data.snapshot.column]}
              <span className="ml-2 text-sm font-normal text-ink">{data.snapshot.sideLabel}</span>
            </h2>
            <p className="mt-2 text-sm leading-6">{data.snapshot.summary}</p>
            <p className="mt-2 text-xs text-muted">{data.snapshot.layer}</p>
          </section>
          <section className="rounded-xl border border-line bg-paper p-4">
            <p className="text-xs text-muted">当前 K 线复算 · {data.fetchedAt}</p>
            <h2 className={`mt-1 text-lg font-semibold ${columnTone(data.live.column)}`}>
              {data.live.columnLabel}
              <span className="ml-2 text-sm font-normal text-ink">{data.live.sideLabel}</span>
            </h2>
            <p className="mt-2 text-sm leading-6">{data.live.summary}</p>
            <p className="mt-2 text-xs text-muted">{data.live.agree ? "和快照同一栏。" : "和快照不是同一栏。图上画的是这次 K 线算出来的位置。"}</p>
            {data.live.warnings.length > 0 ? <p className="mt-2 text-xs text-nodata">{data.live.warnings.join("，")}</p> : null}
          </section>
          <dl className="space-y-3 rounded-xl border border-line bg-paper p-4 text-sm">
            <div>
              <dt className="text-xs text-muted">作废</dt>
              <dd className="mt-1 leading-6">{data.live.column === "HARD_SIGNAL" ? data.live.invalidate : data.snapshot.invalidate}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">下次</dt>
              <dd className="mt-1 leading-6">{data.live.nextAction}</dd>
            </div>
            {data.levels ? (
              <div>
                <dt className="text-xs text-muted">图上的位置</dt>
                <dd className="mt-1 space-y-1 leading-6">
                  {data.levels.lines.map((line) => (
                    <div key={`${line.kind}-${line.price}`}>{line.title}</div>
                  ))}
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="text-xs text-muted">方向</dt>
              <dd className="mt-1 leading-6">{data.live.biasNote}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">合约</dt>
              <dd className="mt-1">{data.contract}</dd>
            </div>
          </dl>
          <p className="px-1 text-xs leading-5 text-muted">{data.habitNote}</p>
          <p className="px-1 text-xs leading-5 text-muted">个人研究记录，不是下单指令。价格以你的交易终端为准。</p>
        </aside>
      </main>
    </div>
  );
}
