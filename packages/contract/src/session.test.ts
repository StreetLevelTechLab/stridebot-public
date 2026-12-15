// Shared session-manager lifecycle: single-flight acquire, renew-first,
// margin handling, storage round-trip. These pin the behavior the web
// shim previously implemented inline (and its tests asserted via api).

import { describe, expect, it, vi } from "vitest";
import { createSessionManager, isGrantLive, memorySessionStorage, type SessionGrant } from "./session";

const grant = (token: string, expiresAt: number): SessionGrant => ({ token, expiresAt });

describe("isGrantLive", () => {
  it("boundary: live only strictly beyond now+margin", () => {
    expect(isGrantLive({ token: "t", expiresAt: 1000 }, 900)).toBe(true); // 100s left > 30s margin
    expect(isGrantLive({ token: "t", expiresAt: 1000 }, 969)).toBe(true); // 31s left
    expect(isGrantLive({ token: "t", expiresAt: 1000 }, 970)).toBe(false); // exactly at margin
    expect(isGrantLive({ token: "t", expiresAt: 1000 }, 1000)).toBe(false); // expired
  });

  it("null/undefined grants are never live; custom margin honored", () => {
    expect(isGrantLive(null, 900)).toBe(false);
    expect(isGrantLive(undefined, 900)).toBe(false);
    expect(isGrantLive({ token: "t", expiresAt: 1000 }, 900, 0)).toBe(true);
    expect(isGrantLive({ token: "t", expiresAt: 1000 }, 900, 200)).toBe(false);
  });
});

describe("createSessionManager", () => {
  it("acquires once and single-flights parallel ensure() calls", async () => {
    let calls = 0;
    const mgr = createSessionManager({
      storage: memorySessionStorage(),
      acquire: async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 5));
        return grant("tok-1", 9_999_999_999);
      },
      nowSec: () => 1000,
    });
    await Promise.all([mgr.ensure(), mgr.ensure(), mgr.ensure()]);
    expect(calls).toBe(1);
    expect(mgr.header()).toEqual({ "X-MiniApp-Session": "tok-1" });
    await mgr.ensure();
    expect(calls).toBe(1);
  });

  it("renews with the live token before re-acquiring", async () => {
    const acquire = vi.fn(async () => grant("fresh", 2000));
    const renew = vi.fn(async () => grant("renewed", 3000));
    const mgr = createSessionManager({
      storage: memorySessionStorage(grant("stale", 1010)), // within 30s margin at now=1000? no: 1010 < 1030 → stale
      acquire,
      renew,
      nowSec: () => 1000,
    });
    await mgr.ensure();
    expect(renew).toHaveBeenCalledTimes(1);
    expect(acquire).not.toHaveBeenCalled();
    expect(mgr.peek()?.token).toBe("renewed");
  });

  it("falls back to acquire when renew fails", async () => {
    const mgr = createSessionManager({
      storage: memorySessionStorage(grant("stale", 1010)),
      acquire: async () => grant("fresh", 9000),
      renew: async () => {
        throw new Error("renew rejected");
      },
      nowSec: () => 1000,
    });
    await mgr.ensure();
    expect(mgr.peek()?.token).toBe("fresh");
  });

  it("loads a persisted grant without acquiring", async () => {
    const storage = memorySessionStorage(grant("persisted", 9000));
    const mgr = createSessionManager({
      storage,
      acquire: async () => grant("new", 9000),
      nowSec: () => 1000,
    });
    await mgr.ensure();
    expect(mgr.header()).toEqual({ "X-MiniApp-Session": "persisted" });
  });

  it("setGrant persists for the next manager over the same storage (mobile reinstall of flow)", async () => {
    const storage = memorySessionStorage();
    const first = createSessionManager({ storage, acquire: async () => grant("x", 1), nowSec: () => 1000 });
    await first.setGrant(grant("from-otp", 9000));
    const second = createSessionManager({
      storage,
      acquire: async () => grant("should-not-run", 9000),
      nowSec: () => 1000,
    });
    await second.ensure();
    expect(second.header()).toEqual({ "X-MiniApp-Session": "from-otp" });
    await second.clear();
    expect(second.header()).toEqual({});
    expect(await storage.load()).toBeNull();
  });

  it("storage save/clear failures never fail the session (memory grant wins)", async () => {
    const broken = {
      load: async () => null,
      save: async () => {
        throw new Error("keychain locked");
      },
      clear: async () => {
        throw new Error("keychain locked");
      },
    };
    const mgr = createSessionManager({
      storage: broken,
      acquire: async () => grant("tok", 9000),
      nowSec: () => 1000,
    });
    await mgr.ensure(); // must not throw despite save() failing
    expect(mgr.header()).toEqual({ "X-MiniApp-Session": "tok" });
    await mgr.setGrant(grant("tok2", 9000)); // must not throw either
    expect(mgr.header()).toEqual({ "X-MiniApp-Session": "tok2" });
    await mgr.clear(); // must not throw despite clear() failing
    expect(mgr.peek()).toBeNull();
  });

  it("clear() during an in-flight ensure() cannot be resurrected by it", async () => {
    const storage = memorySessionStorage();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const mgr = createSessionManager({
      storage,
      acquire: async () => {
        await gate;
        return grant("late", 9000);
      },
      nowSec: () => 1000,
    });
    const flight = mgr.ensure();
    const cleared = mgr.clear(); // must serialize AFTER the flight, then win
    release();
    await flight;
    await cleared;
    expect(mgr.peek()).toBeNull();
    expect(await storage.load()).toBeNull();
  });

  it("setGrant() during an in-flight ensure() wins over the late acquire", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const mgr = createSessionManager({
      storage: memorySessionStorage(),
      acquire: async () => {
        await gate;
        return grant("acquired", 9000);
      },
      nowSec: () => 1000,
    });
    const flight = mgr.ensure();
    const adopted = mgr.setGrant(grant("adopted", 9000));
    release();
    await flight;
    await adopted;
    expect(mgr.peek()?.token).toBe("adopted");
  });

  it("propagates acquire failure and clears state", async () => {
    const mgr = createSessionManager({
      storage: memorySessionStorage(grant("stale", 1010)),
      acquire: async () => {
        throw new Error("no credential");
      },
      nowSec: () => 1000,
    });
    await expect(mgr.ensure()).rejects.toThrow("no credential");
    expect(mgr.peek()).toBeNull();
    expect(mgr.header()).toEqual({});
  });
});
