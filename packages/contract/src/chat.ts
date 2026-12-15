// Chat wire types + incremental SSE parser (Phase 1 contract, spec §3.4).
//
// Pure and transport-agnostic: the web app and the Expo app both feed
// decoded text chunks in whatever slices the platform produced (fetch
// reader, XHR progress) and get whole events out. Block shapes mirror
// bot/webhook/chat_blocks.py exactly.

import { z } from "zod";

export interface TextBlock {
  type: "text";
  text: string;
}

export interface TableBlock {
  type: "table";
  headers: string[] | null;
  rows: string[][];
}

export interface CodeBlock {
  type: "code";
  language: string | null;
  text: string;
}

/** Backend quick-action callback (bot/webhook/chat_blocks.py): a
 * Telegram inline-button callback the chat surfaces map client-side
 * (e.g. `settings_main` navigates to App → Settings). */
export interface CallbackAction {
  kind: "callback";
  data: string;
  [key: string]: unknown;
}

export interface ButtonsBlock {
  type: "buttons";
  buttons: { label: string; action: string | CallbackAction }[];
}

export type ChatBlock = TextBlock | TableBlock | CodeBlock | ButtonsBlock;

export type ChatStreamEvent =
  | { type: "started"; message_id: string; role: string }
  | { type: "delta"; text: string }
  | { type: "done"; message_id: string; text: string; blocks: ChatBlock[] }
  // message_id is always present on backend-emitted errors; it is
  // optional here only because the parser itself synthesizes an error
  // event (no id available) for malformed payloads.
  | { type: "error"; message_id?: string; message?: string; [key: string]: unknown };

export interface ChatHistoryMessage {
  role: string;
  text: string;
  blocks: ChatBlock[];
  /** ISO-8601 server timestamp; null when unknown (legacy rows). */
  created_at?: string | null;
}

export const chatHistorySchema = z
  .object({
    ok: z.boolean(),
    messages: z
      .array(
        z
          .object({
            role: z.string(),
            text: z.string(),
            blocks: z.array(z.unknown()),
            created_at: z.string().nullable().optional(),
          })
          .passthrough(),
      ),
  })
  .passthrough();

/**
 * Incremental SSE decoder. Feed arbitrary string slices; complete
 * events (``event:`` + ``data:`` terminated by a blank line) come
 * back parsed. Handles CRLF, multi-line data fields, comment lines,
 * and chunks split mid-line or mid-event. Malformed JSON payloads are
 * surfaced as ``error`` events rather than thrown — a streaming
 * surface should render the failure, not crash on it.
 */
export class SseParser {
  #buffer = "";
  #dataLines: string[] = [];

  push(chunk: string): ChatStreamEvent[] {
    this.#buffer += chunk;
    const events: ChatStreamEvent[] = [];
    let idx: number;
    while ((idx = this.#buffer.indexOf("\n")) >= 0) {
      const rawLine = this.#buffer.slice(0, idx).replace(/\r$/, "");
      this.#buffer = this.#buffer.slice(idx + 1);
      const ev = this.#line(rawLine);
      if (ev) events.push(ev);
    }
    return events;
  }

  /** Flush any trailing event at end-of-stream (no final blank line). */
  finish(): ChatStreamEvent[] {
    const events: ChatStreamEvent[] = [];
    if (this.#buffer.trim()) {
      const ev = this.#line(this.#buffer.replace(/\r$/, ""));
      if (ev) events.push(ev);
      this.#buffer = "";
    }
    const ev = this.#dispatch();
    if (ev) events.push(ev);
    return events;
  }

  #line(line: string): ChatStreamEvent | null {
    if (line === "") return this.#dispatch();
    if (line.startsWith(":")) return null; // comment / keepalive
    if (line.startsWith("event:")) {
      // Event name ignored by design: the payload's own `type` is
      // authoritative (see #dispatch).
      return null;
    }
    if (line.startsWith("data:")) {
      this.#dataLines.push(line.slice(5).replace(/^ /, ""));
      return null;
    }
    return null; // unknown field — ignore per SSE spec
  }

  #dispatch(): ChatStreamEvent | null {
    if (this.#dataLines.length === 0) {
      return null;
    }
    const raw = this.#dataLines.join("\n");
    this.#dataLines = [];
    try {
      const parsed = JSON.parse(raw) as ChatStreamEvent;
      // The payload's own `type` is authoritative (backend sends both
      // the SSE event name and `type`); unknown shapes become errors.
      if (parsed && typeof parsed === "object" && typeof (parsed as { type?: unknown }).type === "string") {
        return parsed;
      }
      return { type: "error", message: "malformed stream event" };
    } catch {
      return { type: "error", message: "malformed stream event" };
    }
  }
}
