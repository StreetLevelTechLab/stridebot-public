import { describe, expect, it } from "vitest";
import {
  INTRO_SKIP_WINDOW_MS,
  SPLASH_TIMELINE,
  SPLASH_TIMELINE_REDUCED,
  shouldSkipIntro,
  splashPhaseAt,
  splashTimeline,
} from "./splash";

describe("splash timeline", () => {
  it("orders mark → wordmark → tagline → hold → exit → done", () => {
    const t = SPLASH_TIMELINE;
    expect(splashPhaseAt(0)).toBe("mark");
    expect(splashPhaseAt(t.wordmarkDelay - 1)).toBe("mark");
    expect(splashPhaseAt(t.wordmarkDelay)).toBe("wordmark");
    expect(splashPhaseAt(t.taglineDelay - 1)).toBe("wordmark");
    expect(splashPhaseAt(t.taglineDelay)).toBe("tagline");
    expect(splashPhaseAt(t.taglineDelay + t.taglineIn)).toBe("hold");
    expect(splashPhaseAt(t.total - t.exit - 1)).toBe("hold");
    expect(splashPhaseAt(t.total - t.exit)).toBe("exit");
    expect(splashPhaseAt(t.total - 1)).toBe("exit");
    expect(splashPhaseAt(t.total)).toBe("done");
    expect(splashPhaseAt(t.total + 5000)).toBe("done");
  });

  it("entrances overlap the hold (total is sane for a launch moment)", () => {
    const t = SPLASH_TIMELINE;
    expect(t.taglineDelay + t.taglineIn).toBeLessThan(t.total - t.exit);
    expect(t.total).toBeLessThanOrEqual(2000);
    expect(t.total).toBeGreaterThanOrEqual(1000);
  });

  it("skips the intro replay only within the recent window", () => {
    const now = 1_000_000_000;
    expect(shouldSkipIntro(null, now)).toBe(false);
    expect(shouldSkipIntro(now - 1000, now)).toBe(true);
    expect(shouldSkipIntro(now - INTRO_SKIP_WINDOW_MS + 1, now)).toBe(true);
    expect(shouldSkipIntro(now - INTRO_SKIP_WINDOW_MS, now)).toBe(false);
    expect(shouldSkipIntro(now - 60 * 60_000, now)).toBe(false);
    // Clock skew (stored time in the future) must not skip either.
    expect(shouldSkipIntro(now + 5000, now)).toBe(false);
  });

  it("reduced motion collapses to a near-instant single fade", () => {
    const t = splashTimeline(true);
    expect(t).toBe(SPLASH_TIMELINE_REDUCED);
    expect(t.markIn).toBe(0);
    expect(t.total).toBeLessThanOrEqual(200);
    expect(splashPhaseAt(0, true)).toBe("exit");
    expect(splashPhaseAt(t.total - 1, true)).toBe("exit");
    expect(splashPhaseAt(t.total, true)).toBe("done");
    expect(splashTimeline(false)).toBe(SPLASH_TIMELINE);
  });
});
