import { describe, expect, it } from "vitest";
import { consumeScanBudget, MAX_REQUESTS_PER_WINDOW, WINDOW_MS } from "./rate-limit";

describe("scan budget", () => {
  it("blocks requests past the window cap and recovers after the window", () => {
    const start = 1_700_000_000_000;
    const key = `test-${start}`;
    for (let i = 0; i < MAX_REQUESTS_PER_WINDOW; i++) {
      expect(consumeScanBudget(key, start + i).allowed).toBe(true);
    }
    const blocked = consumeScanBudget(key, start + MAX_REQUESTS_PER_WINDOW);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(consumeScanBudget(key, start + WINDOW_MS + 1).allowed).toBe(true);
  });

  it("keeps separate clients independent", () => {
    const start = 1_700_000_100_000;
    expect(consumeScanBudget(`a-${start}`, start).allowed).toBe(true);
    expect(consumeScanBudget(`b-${start}`, start).allowed).toBe(true);
  });
});
