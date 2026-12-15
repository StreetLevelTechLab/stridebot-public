// Shared session-token lifecycle for both surfaces (spec §3.1).
//
// The mechanics are surface-independent: hold a short-lived server
// token, renew it before it lapses while it is still live, and only
// fall back to a full credential exchange when renewal is impossible.
// What differs is where the token persists and what the fallback
// credential is — web passes an in-memory store + Telegram initData
// exchange; mobile passes a SecureStore-backed store + a stored
// app-auth grant. Inject those and the lifecycle is identical.

export interface SessionGrant {
  token: string;
  /** Expiry as epoch seconds. */
  expiresAt: number;
}

export interface SessionStorage {
  load(): Promise<SessionGrant | null>;
  save(grant: SessionGrant): Promise<void>;
  clear(): Promise<void>;
}

export class SessionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** In-memory storage (web default; tests). */
export function memorySessionStorage(initial: SessionGrant | null = null): SessionStorage {
  let value = initial;
  return {
    async load() {
      return value;
    },
    async save(grant) {
      value = grant;
    },
    async clear() {
      value = null;
    },
  };
}

/**
 * True when *grant* is usable right now, with a safety margin before
 * actual expiry. Shared by the manager core and surface-level expiry
 * watchers (mobile gate) so both agree on the boundary. Pure.
 */
export function isGrantLive(
  grant: SessionGrant | null | undefined,
  nowSec: number,
  marginSec = 30,
): boolean {
  return grant !== null && grant !== undefined && grant.expiresAt > nowSec + marginSec;
}

export interface SessionManager {
  /** Ensure a live session exists (renew-then-acquire), single-flighted. */
  ensure(): Promise<void>;
  /** Synchronous header for best-effort calls that cannot await ensure(). */
  header(): Record<string, string>;
  /** Drop the cached/persisted grant (401 retry path, sign-out). */
  clear(): Promise<void>;
  /** Install a freshly minted grant (app-auth responses on mobile). */
  setGrant(grant: SessionGrant): Promise<void>;
  /** Currently held grant, if any (diagnostics/tests). */
  peek(): SessionGrant | null;
}

export function createSessionManager(opts: {
  storage: SessionStorage;
  /** Full credential exchange (initData on web; stored grant on mobile). */
  acquire: () => Promise<SessionGrant>;
  /** Renew with the still-live token; when omitted, acquire is the only path. */
  renew?: () => Promise<SessionGrant>;
  nowSec?: () => number;
  /** Treat the token as stale this many seconds before actual expiry. */
  marginSec?: number;
}): SessionManager {
  const nowSec = opts.nowSec ?? (() => Date.now() / 1000);
  const margin = opts.marginSec ?? 30;
  let grant: SessionGrant | null = null;
  let loaded = false;
  let inFlight: Promise<void> | null = null;

  const live = (g: SessionGrant | null): g is SessionGrant => isGrantLive(g, nowSec(), margin);

  async function persist(next: SessionGrant): Promise<void> {
    grant = next;
    loaded = true;
    // Persistence is best-effort: a SecureStore/localStorage failure
    // (locked keychain, private mode, quota) must not fail a sign-in
    // that already succeeded server-side — the in-memory grant keeps
    // this launch working; only the next cold start re-signs-in.
    try {
      await opts.storage.save(next);
    } catch {
      /* keep the in-memory grant */
    }
  }

  async function clearGrant(): Promise<void> {
    grant = null;
    loaded = true;
    try {
      await opts.storage.clear();
    } catch {
      /* memory is already cleared; storage failure is not actionable */
    }
  }

  /** Let an in-flight ensure() settle so public mutations (clear /
   * setGrant from 401-retry, sign-out, auth adoption) cannot be
   * overwritten by its late persist — that resurrection race would,
   * e.g., restore a just-cleared token into SecureStore. */
  async function settleInFlight(): Promise<void> {
    if (inFlight) {
      try {
        await inFlight;
      } catch {
        /* the flight's own error path already cleared as needed */
      }
    }
  }

  return {
    async ensure() {
      if (live(grant)) return;
      if (!inFlight) {
        inFlight = (async () => {
          if (!loaded) {
            grant = await opts.storage.load();
            loaded = true;
          }
          if (live(grant)) return;
          if (grant && opts.renew) {
            // Still live server-side for a few more seconds; renewal
            // does not re-present the original credential.
            try {
              await persist(await opts.renew());
              return;
            } catch {
              await clearGrant();
            }
          }
          try {
            await persist(await opts.acquire());
          } catch (err) {
            await clearGrant();
            throw err;
          }
        })().finally(() => {
          inFlight = null;
        });
      }
      await inFlight;
    },
    header(): Record<string, string> {
      return live(grant) ? { "X-MiniApp-Session": grant.token } : {};
    },
    async clear() {
      await settleInFlight();
      await clearGrant();
    },
    async setGrant(next) {
      await settleInFlight();
      await persist(next);
    },
    peek() {
      return grant;
    },
  };
}
