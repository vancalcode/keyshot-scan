import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-lg px-5 py-16">
      <h1 className="text-xl font-semibold">没有这只品种</h1>
      <p className="mt-2 text-sm text-muted">观察池里没有这个代码。</p>
      <Link href="/" className="mt-4 inline-block text-sm underline">
        回扫描台
      </Link>
    </main>
  );
}
