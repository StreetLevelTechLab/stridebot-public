// SSE parser: chunk-boundary safety is the whole point — platforms
// deliver stream slices at arbitrary byte offsets.

import { describe, expect, it } from "vitest";
import { SseParser } from "./chat";

const ev = (type: string, obj: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify(obj)}\n\n`;

describe("SseParser", () => {
  it("parses delta+done across arbitrary chunk splits", () => {
    // message_id is a uuid hex STRING on the real backend
    // (bot/webhook/miniapp_api.py: uuid4().hex) — the fixture mirrors it.
    const mid = "9f1c2ab34d5e6f708192a3b4c5d6e7f8";
    const wire =
      ev("started", { type: "started", message_id: mid, role: "assistant" }) +
      ev("delta", { type: "delta", text: "Hel" }) +
      ev("delta", { type: "delta", text: "lo" }) +
      ev("done", { type: "done", message_id: mid, text: "Hello", blocks: [{ type: "text", text: "Hello" }] });
    const p = new SseParser();
    const out = [...p.push(wire.slice(0, 11)), ...p.push(wire.slice(11, 40)), ...p.push(wire.slice(40))];
    expect(out).toEqual([
      { type: "started", message_id: mid, role: "assistant" },
      { type: "delta", text: "Hel" },
      { type: "delta", text: "lo" },
      { type: "done", message_id: mid, text: "Hello", blocks: [{ type: "text", text: "Hello" }] },
    ]);
    expect(p.finish()).toEqual([]);
  });

  it("parses the backend error event shape (message_id string + message)", () => {
    const mid = "9f1c2ab34d5e6f708192a3b4c5d6e7f8";
    const out = new SseParser().push(ev("error", { type: "error", message_id: mid, message: "boom" }));
    expect(out).toEqual([{ type: "error", message_id: mid, message: "boom" }]);
  });

  it("handles CRLF, comments, and multi-line data", () => {
    const p = new SseParser();
    const out = p.push(": keepalive\r\nevent: delta\r\ndata: {\"type\":\"delta\",\r\ndata: \"text\":\"x\"}\r\n\r\n");
    expect(out).toEqual([{ type: "delta", text: "x" }]);
  });

  it("surfaces malformed JSON as an error event, not a throw", () => {
    const p = new SseParser();
    expect(p.push("event: delta\ndata: {oops\n\n")).toEqual([{ type: "error", message: "malformed stream event" }]);
    // Parser stays usable after a bad event.
    expect(p.push(ev("delta", { type: "delta", text: "ok" }))).toEqual([{ type: "delta", text: "ok" }]);
  });

  it("finish() flushes a trailing event without the blank-line terminator", () => {
    const p = new SseParser();
    expect(p.push('event: done\ndata: {"type":"done","message_id":"abc","text":"","blocks":[]}')).toEqual([]);
    expect(p.finish()).toEqual([{ type: "done", message_id: "abc", text: "", blocks: [] }]);
    expect(p.finish()).toEqual([]);
  });

  it("ignores unknown fields and empty dispatches", () => {
    const p = new SseParser();
    expect(p.push("retry: 1000\n\nid: 3\n\n")).toEqual([]);
  });

  it("byte-at-a-time feeding equals whole-buffer feeding", () => {
    const wire = ev("delta", { type: "delta", text: "héllo 🌐" }) + ev("error", { type: "error", message: "boom" });
    const whole = new SseParser().push(wire);
    const p = new SseParser();
    const drip: unknown[] = [];
    for (const ch of wire) drip.push(...p.push(ch));
    expect(drip).toEqual(whole);
    expect(whole[1]).toEqual({ type: "error", message: "boom" });
  });
});
