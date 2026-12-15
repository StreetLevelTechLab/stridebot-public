import { describe, expect, it } from "vitest";
import {
  dayLabel,
  daySeparatorLabel,
  firstUnseenIndex,
  formatMessageTime,
  isSameLocalDay,
  maxMessageTs,
  parseMessageTs,
} from "./chatDates";

// Local-component construction keeps every case timezone-independent.
const at = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo, d, h, mi).getTime();
const NOW = at(2026, 11, 15, 12, 0); // 15 Dec 2026, noon local

describe("parseMessageTs", () => {
  it("parses ISO strings and epoch numbers", () => {
    expect(parseMessageTs("2026-12-15T09:30:00+01:00")).toBe(Date.parse("2026-12-15T09:30:00+01:00"));
    expect(parseMessageTs(1765783800000)).toBe(1765783800000);
  });

  it("returns null for missing or garbage values", () => {
    expect(parseMessageTs(null)).toBeNull();
    expect(parseMessageTs(undefined)).toBeNull();
    expect(parseMessageTs("")).toBeNull();
    expect(parseMessageTs("not-a-date")).toBeNull();
    expect(parseMessageTs(0)).toBeNull();
    expect(parseMessageTs(Number.NaN)).toBeNull();
  });
});

describe("formatMessageTime", () => {
  it("renders a clock time with minutes", () => {
    expect(formatMessageTime(at(2026, 11, 15, 9, 5))).toContain("9:05");
    expect(formatMessageTime(at(2026, 11, 15, 23, 59))).toContain("11:59");
  });
});

describe("day labels", () => {
  it("isSameLocalDay respects local midnights", () => {
    expect(isSameLocalDay(at(2026, 11, 15, 0, 1), at(2026, 11, 15, 23, 59))).toBe(true);
    expect(isSameLocalDay(at(2026, 11, 15, 23, 59), at(2026, 11, 16, 0, 1))).toBe(false);
  });

  it("dayLabel says Today / Yesterday / a dated label", () => {
    expect(dayLabel(at(2026, 11, 15, 8, 0), NOW)).toBe("Today");
    expect(dayLabel(at(2026, 11, 14, 8, 0), NOW)).toBe("Yesterday");
    const older = dayLabel(at(2026, 10, 2, 8, 0), NOW);
    expect(older).not.toBe("Today");
    expect(older).not.toBe("Yesterday");
    expect(older).toContain("2026");
  });

  it("daySeparatorLabel only fires at a day boundary", () => {
    expect(daySeparatorLabel(null, at(2026, 11, 15, 9, 0), NOW)).toBe("Today");
    expect(daySeparatorLabel(at(2026, 11, 15, 9, 0), at(2026, 11, 15, 10, 0), NOW)).toBeNull();
    expect(daySeparatorLabel(at(2026, 11, 14, 23, 0), at(2026, 11, 15, 0, 1), NOW)).toBe("Today");
    expect(daySeparatorLabel(at(2026, 11, 15, 9, 0), null, NOW)).toBeNull();
    expect(daySeparatorLabel(undefined, at(2026, 10, 2, 9, 0), NOW)).toContain("2026");
  });
});

describe("unseen tracking", () => {
  const msgs = [{ ts: 100 }, { ts: 200 }, {}, { ts: 300 }];

  it("maxMessageTs returns the newest known timestamp", () => {
    expect(maxMessageTs(msgs)).toBe(300);
    expect(maxMessageTs([])).toBe(0);
    expect(maxMessageTs([{}, { ts: null }])).toBe(0);
  });

  it("firstUnseenIndex finds the first message past the watermark", () => {
    expect(firstUnseenIndex(msgs, 150)).toBe(1);
    expect(firstUnseenIndex(msgs, 200)).toBe(3); // strictly newer only
    expect(firstUnseenIndex(msgs, 300)).toBe(-1);
    expect(firstUnseenIndex(msgs, 0)).toBe(-1); // first run: nothing is "new"
  });
});
