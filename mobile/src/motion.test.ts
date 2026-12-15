import { describe, expect, it } from "vitest";
import { entranceDelay, MOTION, segmentedPillTarget } from "./motion";

describe("entranceDelay", () => {
  it("staggers by index up to the cap", () => {
    expect(entranceDelay(0)).toBe(0);
    expect(entranceDelay(1)).toBe(MOTION.staggerStep);
    expect(entranceDelay(3)).toBe(3 * MOTION.staggerStep);
    expect(entranceDelay(MOTION.staggerMax + 10)).toBe(MOTION.staggerMax * MOTION.staggerStep);
  });

  it("is 0 for reduced motion at any index", () => {
    expect(entranceDelay(0, true)).toBe(0);
    expect(entranceDelay(5, true)).toBe(0);
  });

  it("floors fractional and clamps negative indexes", () => {
    expect(entranceDelay(2.9)).toBe(2 * MOTION.staggerStep);
    expect(entranceDelay(-3)).toBe(0);
    expect(entranceDelay(Number.NaN)).toBe(0);
  });
});

describe("segmentedPillTarget", () => {
  const layouts = new Map([
    ["1d", { x: 3, width: 44 }],
    ["7d", { x: 49, width: 44 }],
  ]);

  it("returns the active option's measured layout", () => {
    expect(segmentedPillTarget(layouts, "7d")).toEqual({ x: 49, width: 44 });
  });

  it("returns null before measurement / for unknown values", () => {
    expect(segmentedPillTarget(new Map(), "1d")).toBeNull();
    expect(segmentedPillTarget(layouts, "30d")).toBeNull();
  });
});

describe("MOTION tokens", () => {
  it("keeps the duration scale ordered and stagger bounded", () => {
    expect(MOTION.fast).toBeLessThan(MOTION.base);
    expect(MOTION.base).toBeLessThanOrEqual(MOTION.slow);
    expect(MOTION.staggerMax * MOTION.staggerStep).toBeLessThanOrEqual(400);
  });
});
