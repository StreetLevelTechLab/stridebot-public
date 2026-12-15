import { describe, expect, it } from "vitest";
import { inboxSchema, RESPONSE_SCHEMAS } from "./schemas";

const validMessage = {
  id: 7,
  kind: "alert",
  title: "BTC alert",
  body: "BTC crossed $100k",
  route: "stridebot://app/inbox",
  read: false,
  created_at: "2026-12-12T06:00:00+00:00",
};

describe("inbox schema (Phase 7)", () => {
  it("is registered for the inbox GET route", () => {
    expect(RESPONSE_SCHEMAS["/api/miniapp/inbox"]).toBe(inboxSchema);
  });

  it("parses a full payload and preserves extra backend fields (passthrough)", () => {
    const res = inboxSchema.safeParse({
      ok: true,
      unread_count: 1,
      messages: [{ ...validMessage, future_field: "x" }],
      future_top_level: 1,
    });
    expect(res.success).toBe(true);
  });

  it("accepts null route / created_at and an empty page", () => {
    const res = inboxSchema.safeParse({
      ok: true,
      unread_count: 0,
      messages: [{ ...validMessage, route: null, created_at: null, read: true }],
    });
    expect(res.success).toBe(true);
    expect(inboxSchema.safeParse({ ok: true, unread_count: 0, messages: [] }).success).toBe(true);
  });

  it("rejects structurally broken payloads", () => {
    // Missing unread_count (the badge source) must not silently parse.
    expect(inboxSchema.safeParse({ ok: true, messages: [] }).success).toBe(false);
    // messages must be an array.
    expect(inboxSchema.safeParse({ ok: true, unread_count: 0, messages: {} }).success).toBe(false);
    // Message fields the screen renders are structural.
    const { title: _drop, ...noTitle } = validMessage;
    expect(inboxSchema.safeParse({ ok: true, unread_count: 1, messages: [noTitle] }).success).toBe(false);
    const { read: _drop2, ...noRead } = validMessage;
    expect(inboxSchema.safeParse({ ok: true, unread_count: 1, messages: [noRead] }).success).toBe(false);
    // Wrong primitive types fail rather than rendering as undefined.
    expect(
      inboxSchema.safeParse({ ok: true, unread_count: "3", messages: [validMessage] }).success,
    ).toBe(false);
    expect(
      inboxSchema.safeParse({
        ok: true,
        unread_count: 1,
        messages: [{ ...validMessage, id: "7" }],
      }).success,
    ).toBe(false);
  });
});
