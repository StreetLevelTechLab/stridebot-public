// Chat history snapshot cache: instant restore across remounts
// (app-lock cycles unmount the shell), gate remounts, and process
// death (OEM battery killers). Without it every cold start shows
// a spinner while history refetches — "minimize and reopen
// reloads everything".
//
// Two layers: an in-memory snapshot (survives remounts within the
// process) backed by AsyncStorage (survives process death). The
// snapshot is tagged with a SHA-256 of the session token (owner
// key): a different account — or a renewed/rotated session —
// misses the cache instead of flashing the previous account's
// messages. The raw token is never copied into AsyncStorage;
// only its digest. Fresh server history always replaces the
// snapshot once it arrives; the cache only covers the gap.

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import type { ChatBlock } from "@stridebot/contract/chat";
import { createDebounced } from "./debounce";
import { sessionManager } from "./session";

export interface CachedChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  blocks: ChatBlock[];
  ts?: number;
  scheduled?: boolean;
}

const CACHE_KEY = "stridebot-chat-cache-v1";
const MAX_CACHED = 100;

let memoryMessages: CachedChatMessage[] | null = null;
let memoryOwner: string | null = null;

async function ownerKey(): Promise<string | null> {
  try {
    const token = sessionManager.peek()?.token;
    if (!token) return null;
    return await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, token);
  } catch {
    return null;
  }
}

function sanitize(raw: unknown): CachedChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: CachedChatMessage[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const role = e.role;
    if (role !== "user" && role !== "assistant" && role !== "error") continue;
    if (typeof e.text !== "string") continue;
    out.push({
      id: typeof e.id === "string" && e.id ? e.id : `c${out.length}`,
      role,
      text: e.text,
      blocks: Array.isArray(e.blocks) ? (e.blocks as ChatBlock[]) : [],
      ts: typeof e.ts === "number" && e.ts > 0 ? e.ts : undefined,
      scheduled: e.scheduled === true ? true : undefined,
    });
  }
  return out.slice(-MAX_CACHED);
}

/** Load the snapshot for the current session owner, else null. */
export async function loadChatCache(): Promise<CachedChatMessage[] | null> {
  const owner = await ownerKey();
  if (!owner) return null;
  if (memoryOwner === owner && memoryMessages && memoryMessages.length > 0) {
    return memoryMessages;
  }
  // Owner changed (or first load): drop the stale in-memory copy.
  memoryMessages = null;
  memoryOwner = null;
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const p = parsed as { owner?: unknown; messages?: unknown };
    if (p.owner !== owner) return null;
    const messages = sanitize(p.messages);
    if (messages.length === 0) return null;
    memoryOwner = owner;
    memoryMessages = messages;
    return messages;
  } catch {
    return null;
  }
}

/** Synchronous in-memory remember (remount survival) + async owner bind. */
export function rememberChatSnapshot(messages: readonly CachedChatMessage[]): void {
  memoryMessages = messages.slice(-MAX_CACHED);
  void ownerKey().then((o) => {
    memoryOwner = o;
  });
}

async function persistChatCache(messages: readonly CachedChatMessage[]): Promise<void> {
  const owner = await ownerKey();
  if (!owner) return;
  memoryOwner = owner;
  try {
    await AsyncStorage.setItem(CACHE_KEY, JSON.stringify({ owner, messages: messages.slice(-MAX_CACHED) }));
  } catch {
    // Cache is best-effort; storage failures never break chat.
  }
}

const schedulePersist = createDebounced((messages: readonly CachedChatMessage[]) => {
  void persistChatCache(messages);
}, 500);

/** Remember now (memory layer) and persist debounced (disk layer). */
export function scheduleChatCacheSave(messages: readonly CachedChatMessage[]): void {
  rememberChatSnapshot(messages);
  schedulePersist(messages.slice(-MAX_CACHED));
}
