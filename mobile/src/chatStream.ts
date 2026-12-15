import { SseParser, type ChatStreamEvent } from "@stridebot/contract/chat";
import { API_BASE } from "./config";
import { sessionManager } from "./session";

export interface DeltaBatcher {
  push(text: string): void;
  flush(): void;
  dispose(): void;
}

/**
 * Coalesce streaming deltas into ~30fps state updates. One setState
 * per SSE delta re-lays-out the bubble dozens of times a second
 * (visible stepping/jitter on device); buffering for one frame
 * interval keeps the growth smooth without losing tokens.
 * `flush` forces the pending text out (stream end without a done
 * event); `dispose` drops it (done/error paths supersede it).
 */
export function createDeltaBatcher(onFlush: (text: string) => void, intervalMs = 33): DeltaBatcher {
  let pending = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flushNow = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      const t = pending;
      pending = "";
      onFlush(t);
    }
  };
  return {
    push(text: string) {
      if (!text) return;
      pending += text;
      if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          flushNow();
        }, intervalMs);
      }
    },
    flush: flushNow,
    dispose() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pending = "";
    },
  };
}

export type ChunkTransport = (
  url: string,
  init: { headers: Record<string, string>; body: string },
  onChunk: (text: string) => void,
  signal?: AbortSignal,
) => Promise<{ status: number; errorBody?: string }>;

/**
 * Primary transport: fetch + ReadableStream reader (RN ≥0.81 Hermes
 * streams). Platforms without a stream reader fall back to reading
 * the full response text from the SAME request (never a second POST —
 * that would send the user's message twice). The AbortSignal lets the
 * screen cancel on unmount/timeout instead of streaming into a void
 * (or hanging `sending` forever on a dead connection).
 */
export const fetchChunkTransport: ChunkTransport = async (url, init, onChunk, signal) => {
  const res = await fetch(url, { method: "POST", headers: init.headers, body: init.body, signal });
  if (!res.ok) {
    return { status: res.status, errorBody: await res.text().catch(() => "") };
  }
  const body = (res as unknown as { body?: { getReader?: () => unknown } }).body;
  const reader = body?.getReader?.() as
    | { read: () => Promise<{ done: boolean; value?: Uint8Array }> }
    | undefined;
  if (reader) {
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) onChunk(decoder.decode(value, { stream: true }));
    }
    onChunk(decoder.decode());
    return { status: res.status };
  }
  // No streaming reader on this platform: one-shot text from the same
  // response (the SSE parser handles whole-buffer input identically).
  onChunk(await res.text());
  return { status: res.status };
};

/**
 * Send one chat turn and stream events back. Non-stream failures
 * (4xx/5xx before the first byte, kill switch, rate limit) throw an
 * Error carrying the backend message; in-stream failures arrive as
 * `error` events.
 */
export async function sendChatMessage(
  text: string,
  onEvent: (event: ChatStreamEvent) => void,
  transport: ChunkTransport = fetchChunkTransport,
  signal?: AbortSignal,
): Promise<void> {
  await sessionManager.ensure();
  const parser = new SseParser();
  const result = await transport(
    `${API_BASE}/api/miniapp/chat`,
    {
      headers: { "Content-Type": "application/json", ...sessionManager.header() },
      body: JSON.stringify({ message: text }),
    },
    (chunk) => {
      for (const ev of parser.push(chunk)) onEvent(ev);
    },
    signal,
  );
  if (result.status < 200 || result.status >= 300) {
    let message = `request failed (${result.status})`;
    try {
      const parsed = JSON.parse(result.errorBody ?? "{}") as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      /* keep generic message */
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = result.status;
    throw err;
  }
  for (const ev of parser.finish()) onEvent(ev);
}
