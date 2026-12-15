// Launch-intro timeline (pure; unit-tested). The intro plays once per
// cold start over the native splash: brand mark scales/fades in, the
// wordmark rises, the tagline fades, a short hold, then the overlay
// dissolves into the app. Reduced-motion collapses every segment to
// (near-)instant so the intro is a single calm frame.

export interface SplashTimeline {
  /** Mark entrance duration (ms). */
  markIn: number;
  /** Delay before the wordmark starts (ms). */
  wordmarkDelay: number;
  /** Wordmark entrance duration (ms). */
  wordmarkIn: number;
  /** Delay before the tagline starts (ms). */
  taglineDelay: number;
  /** Tagline entrance duration (ms). */
  taglineIn: number;
  /** Exit fade duration (ms) — also the total under reduced motion. */
  exit: number;
  /** Total intro length (ms) including the hold before exit. */
  total: number;
}

export const SPLASH_TIMELINE: SplashTimeline = {
  markIn: 420,
  wordmarkDelay: 160,
  wordmarkIn: 420,
  taglineDelay: 420,
  taglineIn: 380,
  exit: 380,
  total: 1580,
};

export const SPLASH_TIMELINE_REDUCED: SplashTimeline = {
  markIn: 0,
  wordmarkDelay: 0,
  wordmarkIn: 0,
  taglineDelay: 0,
  taglineIn: 0,
  exit: 160,
  total: 160,
};

export function splashTimeline(reducedMotion: boolean): SplashTimeline {
  return reducedMotion ? SPLASH_TIMELINE_REDUCED : SPLASH_TIMELINE;
}

/** Window during which a reload skips the intro replay (see SplashIntro). */
export const INTRO_SKIP_WINDOW_MS = 10 * 60_000;

/**
 * Whether this launch should skip the intro animation because it was
 * already shown very recently on this install. Expo Go reloads the
 * JS bundle whenever its tunnel drops (screen lock, network switch),
 * and replaying the full splash on every reload reads as flickering
 * between splash and blank. Pure; unit-tested.
 */
export function shouldSkipIntro(lastShownAtMs: number | null, nowMs: number): boolean {
  return lastShownAtMs !== null && nowMs - lastShownAtMs < INTRO_SKIP_WINDOW_MS && nowMs >= lastShownAtMs;
}

export type SplashPhase = "mark" | "wordmark" | "tagline" | "hold" | "exit" | "done";

/** Phase of the intro at an absolute elapsed time (pure). */
export function splashPhaseAt(elapsedMs: number, reducedMotion = false): SplashPhase {
  const t = splashTimeline(reducedMotion);
  if (elapsedMs >= t.total) return "done";
  const exitStart = t.total - t.exit;
  if (elapsedMs >= exitStart) return "exit";
  if (elapsedMs >= t.taglineDelay + t.taglineIn) return "hold";
  if (elapsedMs >= t.taglineDelay) return "tagline";
  if (elapsedMs >= t.wordmarkDelay) return "wordmark";
  return "mark";
}
