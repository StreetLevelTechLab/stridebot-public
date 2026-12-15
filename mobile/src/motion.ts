// Shared motion tokens + pure helpers for the app-wide animation pass.
// Components pair these with RN Animated (native driver where possible)
// and must honor reduced-motion via useReduceMotion (./useReduceMotion —
// kept in its own RN-importing module so this file stays pure/testable).

export const MOTION = {
  /** Small press/hover feedback. */
  fast: 140,
  /** Standard entrance / indicator slide. */
  base: 240,
  /** Screen crossfade. */
  slow: 360,
  /** Per-item entrance stagger step. */
  staggerStep: 45,
  /** Stagger stops growing past this index (later items start together). */
  staggerMax: 8,
} as const;

/** Entrance delay for the item at `index`; 0 when reduced motion is on. */
export function entranceDelay(index: number, reducedMotion = false): number {
  if (reducedMotion) return 0;
  const i = Math.max(0, Math.floor(index) || 0);
  return Math.min(i, MOTION.staggerMax) * MOTION.staggerStep;
}

export interface PillLayout {
  x: number;
  width: number;
}

/** Measured layout of the active segmented option, if known yet. */
export function segmentedPillTarget(
  layouts: ReadonlyMap<string, PillLayout>,
  value: string,
): PillLayout | null {
  return layouts.get(value) ?? null;
}
