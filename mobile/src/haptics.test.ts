// Haptics helper: expo-haptics + react-native Platform fully mocked
// (haptics.ts lazy-loads the module and swallows every failure).

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  os: "ios" as string,
  impact: vi.fn(async (_style?: string) => {}),
  selection: vi.fn(async () => {}),
  notification: vi.fn(async (_type?: string) => {}),
  perform: vi.fn(async (_type?: string) => {}),
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
}));
vi.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Light: "light" },
  NotificationFeedbackType: { Success: "success", Error: "error" },
  AndroidHaptics: {
    Context_Click: "context-click",
    Clock_Tick: "clock-tick",
    Confirm: "confirm",
    Reject: "reject",
  },
  impactAsync: state.impact,
  selectionAsync: state.selection,
  notificationAsync: state.notification,
  performAndroidHapticsAsync: state.perform,
}));

const tick = () => new Promise((r) => setTimeout(r, 0));

async function loadHaptics() {
  vi.resetModules();
  return import("./haptics");
}

describe("haptics", () => {
  beforeEach(() => {
    state.os = "ios";
    state.impact.mockClear();
    state.selection.mockClear();
    state.notification.mockClear();
    state.perform.mockClear();
    state.impact.mockResolvedValue(undefined);
    state.selection.mockResolvedValue(undefined);
    state.notification.mockResolvedValue(undefined);
    state.perform.mockResolvedValue(undefined);
    vi.resetModules();
  });

  it("fires the right primitives on native", async () => {
    const h = await loadHaptics();
    h.hapticTap();
    h.hapticSelect();
    h.hapticSuccess();
    h.hapticError();
    await tick();
    await tick();
    expect(state.impact).toHaveBeenCalledWith("light");
    expect(state.selection).toHaveBeenCalledTimes(1);
    expect(state.notification).toHaveBeenCalledWith("success");
    expect(state.notification).toHaveBeenCalledWith("error");
  });

  it("uses framework predefined effects on Android (device report: waveform ticks imperceptible)", async () => {
    state.os = "android";
    const h = await loadHaptics();
    h.hapticTap();
    h.hapticSelect();
    h.hapticSuccess();
    h.hapticError();
    await tick();
    await tick();
    await tick();
    expect(state.perform).toHaveBeenCalledWith("context-click");
    expect(state.perform).toHaveBeenCalledWith("clock-tick");
    expect(state.perform).toHaveBeenCalledWith("confirm");
    expect(state.perform).toHaveBeenCalledWith("reject");
    expect(state.impact).not.toHaveBeenCalled();
    expect(state.selection).not.toHaveBeenCalled();
    expect(state.notification).not.toHaveBeenCalled();
  });

  it("falls back to waveforms on Android when the predefined effect is unsupported", async () => {
    state.os = "android";
    state.perform.mockRejectedValue(new Error("unsupported on this OS version"));
    const h = await loadHaptics();
    h.hapticTap();
    h.hapticSelect();
    h.hapticSuccess();
    h.hapticError();
    await tick();
    await tick();
    await tick();
    await tick();
    await tick();
    expect(state.impact).toHaveBeenCalledWith("light");
    expect(state.selection).toHaveBeenCalledTimes(1);
    expect(state.notification).toHaveBeenCalledWith("success");
    expect(state.notification).toHaveBeenCalledWith("error");
  });

  it("is a no-op on web", async () => {
    state.os = "web";
    const h = await loadHaptics();
    h.hapticTap();
    h.hapticSelect();
    await tick();
    expect(state.impact).not.toHaveBeenCalled();
    expect(state.selection).not.toHaveBeenCalled();
  });

  it("swallows module failures", async () => {
    state.impact.mockRejectedValue(new Error("no hardware"));
    const h = await loadHaptics();
    expect(() => h.hapticTap()).not.toThrow();
    await tick();
    await tick();
  });
});
