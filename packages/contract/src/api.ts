// Shared API client core for both surfaces (spec §3.1).
//
// Behavior mirrors the original web-only client exactly: session token
// on every call, one retry on a stale-session 401 for idempotent reads
// only (a POST that 401s after a side effect is never duplicated),
// zod schema guard on known GET responses, per-request correlation ID.
// Surfaces inject base URL, session manager, fetch, and log hooks.

import { RESPONSE_SCHEMAS } from "./schemas";
import { SessionError, type SessionManager } from "./session";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** User-safe copy for connectivity failures (never the raw native
 * exception text — "java.net.UnknownHostException: …" must not
 * reach the UI). */
export const NETWORK_ERROR_MESSAGE = "Couldn't reach StrideBot. Check your connection and try again.";

/** User-safe copy when the backend reply can't be understood. */
export const UNEXPECTED_RESPONSE_MESSAGE = "StrideBot sent an unexpected response. Please try again.";

const NETWORK_FAILURE_RE =
  /fetch failed|failed to fetch|network request failed|load failed|unable to resolve|unknownhost|no address associated|econnrefused|enotfound|etimedout|timed?\s*out|network error/i;

/**
 * Map any thrown value to user-safe display text. Server-curated
 * ApiError/SessionError messages and deliberate plain-Error copy
 * pass through; raw network/runtime failures collapse to the
 * friendly connectivity message. Raw reasons still go to logs
 * via onError — they just never reach the screen.
 */
export function friendlyErrorMessage(e: unknown): string {
  if (e instanceof ApiError || e instanceof SessionError) return e.message;
  const raw = e instanceof Error ? e.message : "";
  if (!raw) return "Something went wrong. Please try again.";
  if (NETWORK_FAILURE_RE.test(raw)) return NETWORK_ERROR_MESSAGE;
  return raw;
}

export interface ApiRequestInfo {
  method: string;
  route: string;
  status: number;
  durationMs: number;
  requestId: string;
}

export interface ApiClientDeps {
  baseUrl: string;
  session: SessionManager;
  fetchFn?: typeof fetch;
  newRequestId?: () => string;
  onRequest?: (info: ApiRequestInfo) => void;
  onError?: (info: ApiRequestInfo & { reason: string }) => void;
  /** Fired once when a 401 is terminal (no retry left): the session is
   * revoked/expired server-side. Surfaces with a persisted grant and no
   * re-acquire path (mobile) use this to bounce to sign-in immediately
   * instead of leaving dead screens until the expiry watcher fires. */
  onUnauthorized?: () => void;
}

export interface ApiCallOptions {
  /** Do NOT treat a 401 from this call as session revocation (no
   * onUnauthorized bounce). For authenticated calls whose domain
   * errors can be 401s that are NOT session failures — e.g. an
   * invalid OTP code on older backends (newer backends answer 422). */
  suppressUnauthorized?: boolean;
}

export interface ApiClient {
  api<T>(path: string, init?: RequestInit, opts?: ApiCallOptions): Promise<T>;
  apiUrl(path: string): string;
}

let fallbackIdCounter = 0;

export function createApiClient(deps: ApiClientDeps): ApiClient {
  const baseUrl = deps.baseUrl.replace(/\/$/, "");
  const fetchFn: typeof fetch = deps.fetchFn ?? ((...args) => fetch(...args));
  const newRequestId =
    deps.newRequestId ??
    (() => `req-${Date.now().toString(36)}-${(fallbackIdCounter++).toString(36)}`);

  function apiUrl(path: string): string {
    return `${baseUrl}${path}`;
  }

  async function api<T>(path: string, init?: RequestInit, opts?: ApiCallOptions): Promise<T> {
    let unauthorizedNotified = false;
    const notifyUnauthorized = () => {
      if (unauthorizedNotified || opts?.suppressUnauthorized) return;
      unauthorizedNotified = true;
      deps.onUnauthorized?.();
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const requestId = newRequestId();
      const method = (init?.method ?? "GET").toUpperCase();
      // Path only — never log the URL with query strings (they can carry data).
      const route = path.split("?")[0];
      const started = performance.now();

      try {
        await deps.session.ensure();
        const res = await fetchFn(apiUrl(path), {
          ...init,
          headers: {
            "Content-Type": "application/json",
            ...deps.session.header(),
            "X-Request-Id": requestId,
            ...(init?.headers ?? {}),
          },
        });
        const text = await res.text();
        let data: unknown;
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          throw new ApiError(res.status, UNEXPECTED_RESPONSE_MESSAGE);
        }
        // Only idempotent reads are auto-retried: a stale session is the
        // only 401 worth repeating.
        if (res.status === 401 && attempt === 0 && (method === "GET" || method === "HEAD")) {
          await deps.session.clear();
          continue;
        }
        if (!res.ok) {
          if (res.status === 401) notifyUnauthorized();
          const msg = (data as { error?: string })?.error ?? `request failed (${res.status})`;
          throw new ApiError(res.status, msg);
        }
        // Guard known GET responses against a backend shape change.
        const schema = method === "GET" ? RESPONSE_SCHEMAS[route] : undefined;
        if (schema) {
          const parsed = schema.safeParse(data);
          if (!parsed.success) {
            // Zod detail stays out of the user-facing message.
            throw new ApiError(res.status, UNEXPECTED_RESPONSE_MESSAGE);
          }
        }
        deps.onRequest?.({ method, route, status: res.status, durationMs: performance.now() - started, requestId });
        return data as T;
      } catch (e) {
        // ensure() itself can surface the terminal 401 (expired grant,
        // no re-acquire path) before any fetch happens.
        if ((e instanceof ApiError || e instanceof SessionError) && e.status === 401) {
          notifyUnauthorized();
        }
        deps.onError?.({
          method,
          route,
          status: e instanceof ApiError || e instanceof SessionError ? e.status : 0,
          durationMs: performance.now() - started,
          requestId,
          reason: e instanceof Error ? e.message : "network error",
        });
        // Known errors (server-curated messages, session errors)
        // pass through; raw fetch/runtime failures become a
        // friendly status-0 ApiError — the raw reason above is
        // for logs only, never the screen.
        if (e instanceof ApiError || e instanceof SessionError) throw e;
        throw new ApiError(0, friendlyErrorMessage(e));
      }
    }
    throw new ApiError(401, "session refresh failed");
  }

  return { api, apiUrl };
}
