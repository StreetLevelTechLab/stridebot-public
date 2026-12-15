import { describe, expect, it } from "vitest";
import {
  COMPOSER_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  composerHeightFromContent,
  keyboardHeightFromEvent,
  nextStickState,
  stickAfterScroll,
} from "./keyboard";

describe("composerHeightFromContent", () => {
  it("clamps content height between one line and the cap", () => {
    expect(composerHeightFromContent(0)).toBe(COMPOSER_MIN_HEIGHT);
    expect(composerHeightFromContent(20)).toBe(COMPOSER_MIN_HEIGHT);
    expect(composerHeightFromContent(36)).toBe(36);
    expect(composerHeightFromContent(56)).toBe(56);
    expect(composerHeightFromContent(120)).toBe(120);
    expect(composerHeightFromContent(400)).toBe(COMPOSER_MAX_HEIGHT);
  });

  it("falls back to one line for malformed heights", () => {
    expect(composerHeightFromContent(Number.NaN)).toBe(COMPOSER_MIN_HEIGHT);
    expect(composerHeightFromContent(-10)).toBe(COMPOSER_MIN_HEIGHT);
    expect(composerHeightFromContent(Number.POSITIVE_INFINITY)).toBe(COMPOSER_MIN_HEIGHT);
  });
});

describe("keyboardHeightFromEvent", () => {
  it("extracts finite positive heights", () => {
    expect(keyboardHeightFromEvent({ endCoordinates: { height: 291 } })).toBe(291);
    expect(keyboardHeightFromEvent({ endCoordinates: { height: 0 } })).toBe(0);
  });

  it("defaults to 0 for missing/malformed events", () => {
    expect(keyboardHeightFromEvent(null)).toBe(0);
    expect(keyboardHeightFromEvent(undefined)).toBe(0);
    expect(keyboardHeightFromEvent({})).toBe(0);
    expect(keyboardHeightFromEvent({ endCoordinates: {} })).toBe(0);
    expect(keyboardHeightFromEvent({ endCoordinates: { height: -10 } })).toBe(0);
    expect(keyboardHeightFromEvent({ endCoordinates: { height: Number.NaN } })).toBe(0);
  });
});

describe("nextStickState", () => {
  it("sticks near the bottom and unsticks only beyond the threshold", () => {
    expect(nextStickState(0, 0, false)).toBe(true);
    expect(nextStickState(119, 0, false)).toBe(true);
    expect(nextStickState(121, 0, true)).toBe(false);
    expect(nextStickState(500, 0, true)).toBe(false);
  });

  it("keyboard height widens the hysteresis band (no false unstick on open)", () => {
    // Keyboard just opened: distance reads ~kbHeight though user is at bottom.
    expect(nextStickState(300, 300, true)).toBe(true);
    expect(nextStickState(419, 300, true)).toBe(true);
    // Deliberately scrolled well up beyond the band: unstick.
    expect(nextStickState(421, 300, true)).toBe(false);
    // Inside the band while unstuck: stays unstuck until near bottom.
    expect(nextStickState(300, 300, false)).toBe(false);
    expect(nextStickState(50, 300, false)).toBe(true);
  });

  it("negative/huge keyboard heights clamp safely", () => {
    expect(nextStickState(121, -50, true)).toBe(false);
    expect(nextStickState(10_000, 300, true)).toBe(false);
  });
});

describe("stickAfterScroll", () => {
  it("upward movement unsticks immediately (user reading history)", () => {
    expect(stickAfterScroll(1000, 400, 600, 0, true)).toBe(false);
    // Even inside the distance hysteresis band (9px up > jitter).
    expect(stickAfterScroll(1000, 991, 150, 0, true)).toBe(false);
  });

  it("keyboard-open upward clamp does not unstick (delegates to hysteresis)", () => {
    // Offset clamped up by keyboard resize, still inside band: stays.
    expect(stickAfterScroll(1000, 700, 300, 300, true)).toBe(true);
    // Deliberate scroll far up with keyboard open: hysteresis unsticks.
    expect(stickAfterScroll(1000, 200, 900, 300, true)).toBe(false);
  });

  it("small upward jitter does not unstick", () => {
    expect(stickAfterScroll(1000, 995, 50, 0, true)).toBe(true);
  });

  it("downward/programmatic movement delegates to distance hysteresis", () => {
    // Mid-stream growth spike while following: offset moved down
    // (our own follow), distance temporarily large but prev state
    // true inside band -> stays stuck via delegation rules:
    expect(stickAfterScroll(500, 900, 300, 300, true)).toBe(true);
    expect(stickAfterScroll(500, 900, 30, 0, false)).toBe(true);
    expect(stickAfterScroll(500, 900, 900, 0, false)).toBe(false);
  });
});
