import { createStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

/** Frozen trade snapshots for review. Never changes when行情 moves. */
export async function GET() {
  const store = createStore();
  const entries = await store.getArchive().catch(() => []);
  return Response.json({ entries });
}
