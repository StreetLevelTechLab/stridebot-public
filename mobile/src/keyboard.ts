/**
 * Composer height bounds: one line (lineHeight 20 + paddingVertical
 * 8x2) up to ~6 lines. The composer's maxHeight style mirrors
 * COMPOSER_MAX_HEIGHT — keep the two in sync.
 */
export const COMPOSER_MIN_HEIGHT = 36;
export const COMPOSER_MAX_HEIGHT = 120;

/**
 * Explicit composer height from a TextInput content-size event
 * (pure; unit-tested). Auto-grow is platform-dependent: Android
 * grows multiline inputs natively only while numberOfLines is
 * unset (setting it caps maxLines — see ChatScreen), iOS/web
 * reliably report the full content height here, so the composer
 * pins its height to this clamped insert and scrolls internally
 * past the cap there. Android does not pin: its event reports
 * layout size, which would ratchet up and never shrink.
 */
export function composerHeightFromContent(contentHeight: number): number {
  if (!Number.isFinite(contentHeight) || contentHeight <= 0) return COMPOSER_MIN_HEIGHT;
  return Math.min(Math.max(contentHeight, COMPOSER_MIN_HEIGHT), COMPOSER_MAX_HEIGHT);
}

/** Keyboard height from a show/frame event (pure; unit-tested). */
export function keyboardHeightFromEvent(e: { endCoordinates?: { height?: number } } | null | undefined): number {
  const h = e?.endCoordinates?.height;
  return typeof h === "number" && Number.isFinite(h) && h > 0 ? h : 0;
}

/**
 * Stick-to-bottom state transition for the chat list (pure; unit-tested).
 *
 * Opening the keyboard shrinks the list viewport by the keyboard height,
 * which inflates the naive distance-from-bottom by exactly that much —
 * a distance-only check then misreads "at the bottom" as "scrolled up"
 * and stops following the stream (replies grow below the fold). The
 * hysteresis band [120, 120 + kbHeight] keeps the previous state, so
 * only a deliberate scroll up beyond the keyboard-inflated distance
 * unsticks, and returning near the bottom (< 120) re-sticks.
 */
export function nextStickState(distanceFromBottom: number, kbHeight: number, stuck: boolean): boolean {
  if (distanceFromBottom < 120) return true;
  if (distanceFromBottom > 120 + Math.max(0, kbHeight)) return false;
  return stuck;
}

/**
 * Direction-aware stick transition for scroll events. Programmatic
 * follow-scrolls only ever move DOWN toward the end; an upward
 * offset jump is the user deliberately reading history, so it
 * unsticks immediately — even when the distance hysteresis band
 * would otherwise keep the old state. (Distance-only tracking
 * also unstuck mid-stream: content growth spiked the distance
 * between follow ticks while the app itself was following.)
 */
export function stickAfterScroll(
  prevOffset: number,
  offset: number,
  distanceFromBottom: number,
  kbHeight: number,
  stuck: boolean,
): boolean {
  // Keyboard open: viewport resize can clamp the offset upward
  // without any user scroll — that must not unstick. With the
  // keyboard up, deliberate scroll-ups are handled by the
  // distance hysteresis band instead (its original purpose).
  if (kbHeight <= 0 && offset < prevOffset - 8) return false;
  return nextStickState(distanceFromBottom, kbHeight, stuck);
}
