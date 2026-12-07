import { describe, expect, it } from "vitest";

import { dailyContractFor } from "./feed";

describe("dailyContractFor", () => {
  it("keeps an already-continuous contract", () => {
    expect(dailyContractFor("SS0")).toBe("SS0");
    expect(dailyContractFor("J0")).toBe("J0");
  });

  it("rewrites a delivery-month contract to its continuous series", () => {
    expect(dailyContractFor("SS2701")).toBe("SS0");
    expect(dailyContractFor("RB2605")).toBe("RB0");
    expect(dailyContractFor("SR601")).toBe("SR0");
  });

  it("passes through codes without digits", () => {
    expect(dailyContractFor("SS")).toBe("SS");
  });
});
