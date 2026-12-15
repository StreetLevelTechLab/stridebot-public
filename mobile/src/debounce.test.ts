import { afterEach, describe, expect, it, vi } from "vitest";
import { createDebounced } from "./debounce";

describe("createDebounced", () => {
  afterEach(() => vi.useRealTimers());

  it("coalesces a burst to the trailing call only", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = createDebounced(fn, 300);
    debounced("a");
    debounced("ab");
    debounced("abc");
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(299);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith("abc");
  });

  it("re-arms after firing and cancel() drops a pending call", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = createDebounced(fn, 100);
    debounced("x");
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledWith("x");
    debounced("y");
    debounced.cancel();
    vi.advanceTimersByTime(500);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
