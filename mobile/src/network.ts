// Connectivity state (Tier 2): lazy-loaded NetInfo so test graphs
// never pull the native module (appLock pattern) and environments
// without it degrade to "optimistically online". Used for the
// offline banner and to pause the inbox badge poll while offline.

import { useEffect, useState } from "react";

export interface NetInfoStateLike {
  isConnected?: boolean | null;
  isInternetReachable?: boolean | null;
}

type NetInfoModule = typeof import("@react-native-community/netinfo")["default"];

let modulePromise: Promise<NetInfoModule | null> | null = null;

function loadNetInfo(): Promise<NetInfoModule | null> {
  modulePromise ??= import("@react-native-community/netinfo")
    .then((m) => m.default)
    .catch(() => null);
  return modulePromise;
}

/** Unknown/null fields count as online — only an explicit `false` is offline. */
export function isOnlineState(state: NetInfoStateLike | null | undefined): boolean {
  if (!state) return true;
  return state.isConnected !== false && state.isInternetReachable !== false;
}

/**
 * Subscribe to connectivity changes. The callback fires with the
 * current state as soon as NetInfo responds (its listener invokes
 * immediately), then on every change. Returns an unsubscribe.
 */
export function subscribeToNetwork(cb: (online: boolean) => void): () => void {
  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  void loadNetInfo().then((netInfo) => {
    if (!netInfo || disposed) return;
    unsubscribe = netInfo.addEventListener((state) => {
      if (!disposed) cb(isOnlineState(state));
    });
  });
  // Web fallback: NetInfo's web implementation keys off
  // navigator.connection 'change' events in Chromium, which do not
  // reliably fire on real offline transitions (verified 2026-12-13
  // in headless Chromium: navigator.onLine flipped to false, no
  // 'change' event, banner never appeared). Window online/offline
  // events are the reliable web signal — refresh() (not fetch(),
  // which returns the cached state) re-reads navigator.onLine.
  // Feature-detected: absent in native runtimes and in tests.
  let onWindowChange: (() => void) | undefined;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    onWindowChange = () => {
      void loadNetInfo()
        .then((netInfo) => (netInfo ? netInfo.refresh() : null))
        .then((state) => {
          if (!disposed && state) cb(isOnlineState(state));
        })
        .catch(() => {});
    };
    window.addEventListener("online", onWindowChange);
    window.addEventListener("offline", onWindowChange);
  }
  return () => {
    disposed = true;
    unsubscribe?.();
    if (onWindowChange && typeof window !== "undefined") {
      window.removeEventListener("online", onWindowChange);
      window.removeEventListener("offline", onWindowChange);
    }
  };
}

/** React hook: starts optimistic-online until NetInfo reports otherwise. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => subscribeToNetwork(setOnline), []);
  return online;
}
