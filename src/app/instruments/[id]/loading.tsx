export default function LoadingInstrument() {
  return (
    <div className="mx-auto max-w-[1440px] px-5 py-8">
      <p className="text-sm text-muted">正在拉取这只的公开 K 线…</p>
      <div className="mt-4 h-[420px] animate-pulse rounded-xl bg-paper lg:h-[620px]" />
    </div>
  );
}
