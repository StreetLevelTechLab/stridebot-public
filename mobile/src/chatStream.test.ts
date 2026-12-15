import type { ChatStreamEvent } from "@stridebot/contract/chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// sendChatMessage calls sessionManager.ensure() — stub the module with
// an always-authed manager so tests exercise transport+parser only.
// ./config is mocked too: the real one imports expo-constants, which
// pulls react-native's Flow-typed sources into the node test runner.
vi.mock("./session", () => ({
  sessionManager: {
    ensure: async () => {},
    header: () => ({ "X-MiniApp-Session": "tok" }),
  },
}));
vi.mock("./config", () => ({ API_BASE: "https://api.test" }));

import { createDeltaBatcher, fetchChunkTransport, sendChatMessage, type ChunkTransport } from "./chatStream";

const ev = (type: string, obj: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify(obj)}\n\n`;

function fakeTransport(chunks: string[], status = 200, errorBody?: string): ChunkTransport {
  return async (_url, _init, onChunk) => {
    for (const c of chunks) onChunk(c);
    return { status, errorBody };
  };
}

describe("fetchChunkTransport (real fetch path)", () => {
  const init = { headers: { "Content-Type": "application/json" }, body: "{}" };

  it("streams via reader when available, exactly one fetch", async () => {
    const chunks = [ev("delta", { type: "delta", text: "A" }), ev("delta", { type: "delta", text: "B" })];
    const encoder = new TextEncoder();
    let reads = 0;
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            const c = chunks[reads++];
            return c === undefined ? { done: true } : { done: false, value: encoder.encode(c) };
          },
        }),
      },
      text: async () => {
        throw new Error("text() must not be called on the reader path");
      },
    }));
    vi.stubGlobal("fetch", fetchFn);
    const seen: string[] = [];
    const res = await fetchChunkTransport("https://api.test/chat", init, (t) => seen.push(t));
    expect(res.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(seen.join("")).toContain('"text":"A"');
    expect(seen.join("")).toContain('"text":"B"');
    vi.unstubAllGlobals();
  });

  it("falls back to whole-text of the SAME response (never a second POST)", async () => {
    const wire = ev("done", { type: "done", message_id: 1, text: "x", blocks: [] });
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: {}, // no getReader on this platform
      text: async () => wire,
    }));
    vi.stubGlobal("fetch", fetchFn);
    const seen: string[] = [];
    const res = await fetchChunkTransport("https://api.test/chat", init, (t) => seen.push(t));
    expect(res.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1); // regression: old XHR fallback re-POSTed
    expect(seen).toEqual([wire]);
    vi.unstubAllGlobals();
  });

  it("non-ok responses return errorBody and emit no chunks", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false,
      status: 503,
      body: {},
      text: async () => JSON.stringify({ error: "unavailable" }),
    }));
    vi.stubGlobal("fetch", fetchFn);
    const seen: string[] = [];
    const res = await fetchChunkTransport("https://api.test/chat", init, (t) => seen.push(t));
    expect(res).toEqual({ status: 503, errorBody: JSON.stringify({ error: "unavailable" }) });
    expect(seen).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe("sendChatMessage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("streams delta+done through arbitrary chunk splits", async () => {
    const wire = ev("delta", { type: "delta", text: "Hel" }) + ev("done", { type: "done", message_id: 3, text: "Hello", blocks: [{ type: "text", text: "Hello" }] });
    const events: ChatStreamEvent[] = [];
    await sendChatMessage("hi", (e) => events.push(e), fakeTransport([wire.slice(0, 9), wire.slice(9, 31), wire.slice(31)]));
    expect(events.map((e) => e.type)).toEqual(["delta", "done"]);
  });

  it("posts {message} to the chat endpoint with the session header", async () => {
    let seenUrl = "";
    let seenBody = "";
    let seenHeaders: Record<string, string> = {};
    const transport: ChunkTransport = async (url, init) => {
      seenUrl = url;
      seenBody = init.body;
      seenHeaders = init.headers;
      return { status: 200 };
    };
    await sendChatMessage("hello bot", () => {}, transport);
    expect(seenUrl).toContain("/api/miniapp/chat");
    expect(JSON.parse(seenBody)).toEqual({ message: "hello bot" });
    expect(seenHeaders["X-MiniApp-Session"]).toBe("tok");
    expect(seenHeaders["Content-Type"]).toBe("application/json");
  });

  it("surfaces pre-stream HTTP failures with the backend message", async () => {
    await expect(
      sendChatMessage("hi", () => {}, fakeTransport([], 429, JSON.stringify({ error: "rate limited" }))),
    ).rejects.toMatchObject({ message: "rate limited", status: 429 });
  });

  it("flushes the trailing event when the stream ends without a blank line", async () => {
    const events: ChatStreamEvent[] = [];
    await sendChatMessage(
      "hi",
      (e) => events.push(e),
      fakeTransport(['event: done\ndata: {"type":"done","message_id":"abc","text":"x","blocks":[]}']),
    );
    expect(events).toEqual([{ type: "done", message_id: "abc", text: "x", blocks: [] }]);
  });

  it("forwards the caller's AbortSignal to the transport", async () => {
    let seenSignal: AbortSignal | undefined;
    const transport: ChunkTransport = async (_url, _init, _onChunk, signal) => {
      seenSignal = signal;
      return { status: 200 };
    };
    const controller = new AbortController();
    await sendChatMessage("hi", () => {}, transport, controller.signal);
    expect(seenSignal).toBe(controller.signal);
  });
});

describe("createDeltaBatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it("coalesces rapid pushes into one flush per interval", () => {
    const flushed: string[] = [];
    const b = createDeltaBatcher((t) => flushed.push(t), 33);
    b.push("a");
    b.push("b");
    b.push("c");
    expect(flushed).toEqual([]);
    vi.advanceTimersByTime(33);
    expect(flushed).toEqual(["abc"]);
    b.push("d");
    vi.advanceTimersByTime(33);
    expect(flushed).toEqual(["abc", "d"]);
  });

  it("flush() forces pending text out immediately", () => {
    const flushed: string[] = [];
    const b = createDeltaBatcher((t) => flushed.push(t), 33);
    b.push("xy");
    b.flush();
    expect(flushed).toEqual(["xy"]);
    vi.advanceTimersByTime(100);
    expect(flushed).toEqual(["xy"]); // no double-flush
  });

  it("dispose() drops pending text and cancels the timer", () => {
    const flushed: string[] = [];
    const b = createDeltaBatcher((t) => flushed.push(t), 33);
    b.push("lost");
    b.dispose();
    vi.advanceTimersByTime(100);
    expect(flushed).toEqual([]);
  });
});
