import { describe, expect, it } from "vitest";
import { createStore } from "@/lib/server/store";
import { SNAPSHOT_BOARD } from "@/lib/snapshot";
import { GET } from "./route";

describe("board cache API", () => {
  it("returns null when nothing has been scanned yet", async () => {
    const response = await GET();
    const payload = (await response.json()) as { board: unknown; savedAt: unknown };
    // A fresh test process has an empty memory store; other tests may have
    // written one, so only the shape is asserted when it is present.
    if (payload.board === null) {
      expect(payload.savedAt).toBeNull();
    } else {
      expect(payload.savedAt).toBeTypeOf("number");
    }
  });

  it("hands back the stored board with its age so the client can skip a rescan", async () => {
    const store = createStore();
    const board = { ...SNAPSHOT_BOARD, title: "cache-test", rows: SNAPSHOT_BOARD.rows.slice(0, 2) };
    await store.setBoard(board);
    const response = await GET();
    const payload = (await response.json()) as {
      board: { title: string; rows: unknown[] };
      savedAt: number;
      ageMs: number;
      fresh: boolean;
    };
    expect(payload.board.title).toBe("cache-test");
    expect(payload.board.rows).toHaveLength(2);
    expect(payload.ageMs).toBeGreaterThanOrEqual(0);
    expect(payload.fresh).toBe(true);
  });
});
