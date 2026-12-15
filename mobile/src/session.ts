import { createSessionManager, SessionError, type SessionManager } from "@stridebot/contract/session";
import { API_BASE } from "./config";
import { secureSessionStorage } from "./storage";

/**
 * Mobile session manager over the shared core. There is no initData on
 * this surface: the credential is the persisted app-auth grant itself
 * (email OTP / social / Telegram-link flows call `setGrant`). App
 * sessions ride a 7d sliding window inside a 30d absolute cap —
 * `acquire` renews on cold start (even sliding-expired, the server
 * grace-renews within the absolute cap) and only fails to the
 * sign-in screen when renewal is refused.
 */
export const sessionManager: SessionManager = createSessionManager({
  storage: secureSessionStorage,
  acquire: async () => {
    let stored;
    try {
      stored = await secureSessionStorage.load();
    } catch (e) {
      // Auth-bound storage read was cancelled/refused at the OS prompt:
      // surface the dedicated "locked" signal so Root re-locks instead
      // of treating it as an expired session (sign-in screen). The
      // contract manager's own first load() hits the same throw on
      // cold start, which the gate maps identically.
      if (e instanceof Error && e.message === "locked") throw new SessionError(401, "locked");
      throw e;
    }
    if (stored && stored.expiresAt > Date.now() / 1000 + 30) {
      return stored;
    }
    if (stored && (await renewSessionIfNeeded(0))) {
      const renewed = sessionManager.peek() ?? (await secureSessionStorage.load());
      if (renewed) return renewed;
    }
    throw new SessionError(401, "session expired — sign in again");
  },
});

/**
 * Sliding renewal via POST /session (the token itself is the
 * credential). Proactive calls pass marginSec=900 (renew when
 * <15min remain, while still live); the cold-start acquire passes
 * 0, which also renews a sliding-expired grant inside the
 * server-side absolute cap. Failures are silent: the normal
 * expiry path (sign-in) handles a lapsed session.
 */
export async function renewSessionIfNeeded(marginSec = 900): Promise<boolean> {
  let stored;
  try {
    stored = sessionManager.peek() ?? (await secureSessionStorage.load());
  } catch {
    // Includes auth-bound prompt cancellation (Error "locked"): a
    // background/timer renewal must never prompt or throw — the
    // foreground acquire path owns the unlock prompt.
    return false;
  }
  if (!stored) return false;
  const now = Date.now() / 1000;
  if (stored.expiresAt - now > marginSec) return false;
  try {
    const res = await fetch(`${API_BASE}/api/miniapp/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-MiniApp-Session": stored.token },
      body: "{}",
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { token?: string; expires_at?: number };
    if (!data.token) return false;
    await sessionManager.setGrant({
      token: data.token,
      expiresAt: data.expires_at ?? now + 3600,
    });
    return true;
  } catch {
    return false;
  }
}

// Terminal-401 notification bus: the API client fires this when the
// server definitively rejects the session (revoked by a merge, expired
// between watcher polls). The root gate subscribes and bounces to
// sign-in immediately instead of leaving dead error screens.
const revokedListeners = new Set<() => void>();
export function notifySessionRevoked(): void {
  for (const fn of revokedListeners) fn();
}
export function onSessionRevoked(fn: () => void): () => void {
  revokedListeners.add(fn);
  return () => {
    revokedListeners.delete(fn);
  };
}
