import { createStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

/** Signal journal. Reads the same store the background tick writes. */
export async function GET() {
  const store = createStore();
  const entries = await store.getJournal().catch(() => []);
  return Response.json({ entries });
}
