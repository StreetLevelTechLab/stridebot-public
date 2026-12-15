import { ApiError, createApiClient, friendlyErrorMessage, type ApiCallOptions } from "@stridebot/contract/api";
import { API_BASE } from "./config";
import { notifySessionRevoked, sessionManager } from "./session";

const client = createApiClient({
  baseUrl: API_BASE,
  session: sessionManager,
  onUnauthorized: notifySessionRevoked,
});

/**
 * In-flight GET dedupe: concurrent identical reads (bootstrap from
 * multiple mounted screens, badge poll racing an inbox-entry
 * refresh) share one HTTP call. Settles evict immediately — no
 * staleness window, mutations never deduped.
 */
const inFlightGet = new Map<string, Promise<unknown>>();
function dedupedApi<T>(path: string, init?: RequestInit, opts?: ApiCallOptions): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return client.api<T>(path, init, opts);
  const key = `${method} ${path}`;
  const existing = inFlightGet.get(key);
  if (existing) return existing as Promise<T>;
  const p = client.api<T>(path, init, opts).finally(() => {
    inFlightGet.delete(key);
  });
  inFlightGet.set(key, p);
  return p;
}

export const api = dedupedApi;
export const apiUrl = client.apiUrl;

/**
 * Unauthenticated JSON POST for the Phase 2/3 auth routes (whose whole
 * point is obtaining a session, so the api client must not demand one
 * first). Returns parsed body + HTTP status without throwing on 4xx —
 * callers branch on status (e.g. 409 merge_required is a flow state).
 */
export async function publicPost<T>(path: string, body: unknown): Promise<{ status: number; data: T }> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  } catch (e) {
    // Raw network exceptions must never reach auth screens.
    throw new ApiError(0, friendlyErrorMessage(e));
  }
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  return { status: res.status, data: data as T };
}
