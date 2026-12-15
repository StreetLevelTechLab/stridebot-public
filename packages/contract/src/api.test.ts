// Shared API client: session attach, idempotent-only 401 retry, zod
// response guard, error surfacing. Fetch is injected — no network.

import { describe, expect, it, vi } from "vitest";
import { createApiClient, ApiError, NETWORK_ERROR_MESSAGE, UNEXPECTED_RESPONSE_MESSAGE } from "./api";
import { createSessionManager, memorySessionStorage, SessionError } from "./session";

function fakeSession() {
  let acquires = 0;
  const session = createSessionManager({
    storage: memorySessionStorage(),
    acquire: async () => ({ token: `tok-${++acquires}`, expiresAt: 9_999_999_999 }),
  });
  return { session, acquireCount: () => acquires };
}

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

describe("barrel exports", () => {
  it("ApiError class is unambiguous now that types.ApiErrorBody is renamed", async () => {
    const barrel = await import("./index");
    expect(barrel.ApiError).toBe(ApiError);
    expect(typeof barrel.createApiClient).toBe("function");
    expect(typeof barrel.createSessionManager).toBe("function");
    expect(typeof barrel.SseParser).toBe("function");
  });
});

describe("createApiClient", () => {
  it("attaches the session header and returns parsed GET data", async () => {
    const { session } = fakeSession();
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)["X-MiniApp-Session"]).toBe("tok-1");
      return res(200, { ok: true, user_id: 7, tier: "free", streak: { streak: 1, total: 2, correct: 1 }, watchlist_count: 0 });
    });
    const client = createApiClient({ baseUrl: "https://api.example.com/", session, fetchFn: fetchFn as never });
    const data = await client.api<{ user_id: number }>("/api/miniapp/bootstrap");
    expect(data.user_id).toBe(7);
    expect(client.apiUrl("/api/miniapp/market")).toBe("https://api.example.com/api/miniapp/market");
  });

  it("retries a GET once after a stale-session 401 (fresh acquire)", async () => {
    const { session, acquireCount } = fakeSession();
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(res(401, { error: "stale" }))
      .mockResolvedValueOnce(res(200, { ok: true, user_id: 7, tier: "free", streak: { streak: 0, total: 0, correct: 0 }, watchlist_count: 0 }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never });
    const data = await client.api<{ user_id: number }>("/api/miniapp/bootstrap");
    expect(data.user_id).toBe(7);
    expect(acquireCount()).toBe(2); // initial + post-401 re-acquire
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("never retries a POST on 401 (side-effect safety)", async () => {
    const { session } = fakeSession();
    const fetchFn = vi.fn(async () => res(401, { error: "stale" }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never });
    await expect(client.api("/api/miniapp/watchlist/add", { method: "POST", body: "{}" })).rejects.toMatchObject({
      status: 401,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("guards known GET responses with the zod schema (friendly generic message)", async () => {
    const { session } = fakeSession();
    const fetchFn = vi.fn(async () => res(200, { ok: true })); // missing required fields
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never });
    await expect(client.api("/api/miniapp/bootstrap")).rejects.toEqual(new ApiError(200, UNEXPECTED_RESPONSE_MESSAGE));
  });

  it("maps raw network failures to a friendly status-0 ApiError (raw reason stays in onError)", async () => {
    const { session } = fakeSession();
    const onError = vi.fn();
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host "x"');
    });
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never, onError });
    await expect(client.api("/api/miniapp/bootstrap")).rejects.toEqual(new ApiError(0, NETWORK_ERROR_MESSAGE));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ status: 0, reason: expect.stringContaining("UnknownHostException") }));
  });

  it("surfaces backend error strings as ApiError", async () => {
    const { session } = fakeSession();
    const fetchFn = vi.fn(async () => res(409, { error: "merge_required" }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never });
    await expect(client.api("/api/miniapp/auth/merge/email", { method: "POST", body: "{}" })).rejects.toEqual(
      new ApiError(409, "merge_required"),
    );
  });

  it("normalizes a lowercase method for retry + schema-guard decisions", async () => {
    const { session, acquireCount } = fakeSession();
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(res(401, { error: "stale" }))
      .mockResolvedValueOnce(res(200, { ok: true, user_id: 7, tier: "free", streak: { streak: 0, total: 0, correct: 0 }, watchlist_count: 0 }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never });
    const data = await client.api<{ user_id: number }>("/api/miniapp/bootstrap", { method: "get" });
    expect(data.user_id).toBe(7);
    expect(acquireCount()).toBe(2); // lowercase "get" still retried as a read
  });

  it("onUnauthorized fires exactly once on a terminal POST 401", async () => {
    const { session } = fakeSession();
    const onUnauthorized = vi.fn();
    const fetchFn = vi.fn(async () => res(401, { error: "revoked" }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never, onUnauthorized });
    await expect(client.api("/api/miniapp/settings", { method: "POST", body: "{}" })).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("suppressUnauthorized: a domain 401 (bad OTP) throws but never bounces the session", async () => {
    const { session } = fakeSession();
    const onUnauthorized = vi.fn();
    const fetchFn = vi.fn(async () => res(401, { error: "invalid or expired code" }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never, onUnauthorized });
    await expect(
      client.api("/api/miniapp/auth/email/link", { method: "POST", body: "{}" }, { suppressUnauthorized: true }),
    ).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("onUnauthorized does NOT fire when the GET retry succeeds", async () => {
    const { session } = fakeSession();
    const onUnauthorized = vi.fn();
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(res(401, { error: "stale" }))
      .mockResolvedValueOnce(res(200, { ok: true, user_id: 7, tier: "free", streak: { streak: 0, total: 0, correct: 0 }, watchlist_count: 0 }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never, onUnauthorized });
    await client.api("/api/miniapp/bootstrap");
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("onUnauthorized fires once when ensure() 401s after the retry clear (no re-acquire)", async () => {
    const storage = memorySessionStorage();
    let acquires = 0;
    const session = createSessionManager({
      storage,
      acquire: async () => {
        acquires += 1;
        if (acquires === 1) return { token: "tok-1", expiresAt: 9_999_999_999 };
        throw new SessionError(401, "session expired — sign in again");
      },
    });
    const onUnauthorized = vi.fn();
    const fetchFn = vi.fn(async () => res(401, { error: "revoked" }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never, onUnauthorized });
    await expect(client.api("/api/miniapp/bootstrap")).rejects.toMatchObject({ status: 401 });
    expect(fetchFn).toHaveBeenCalledTimes(1); // second attempt died in ensure()
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("reports request/error hooks with masked route (no query string)", async () => {
    const { session } = fakeSession();
    const onRequest = vi.fn();
    const onError = vi.fn();
    const fetchFn = vi.fn(async () => res(200, { ok: true, prices: {}, fear_greed: null }));
    const client = createApiClient({ baseUrl: "", session, fetchFn: fetchFn as never, onRequest, onError });
    await client.api("/api/miniapp/market?window=7d&secret=x");
    expect(onRequest).toHaveBeenCalledWith(expect.objectContaining({ route: "/api/miniapp/market", status: 200 }));
    expect(onError).not.toHaveBeenCalled();
  });
});
