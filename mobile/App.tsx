import { isGrantLive } from "@stridebot/contract/session";
import { useFonts } from "expo-font";
import { Observe, ObserveRoot } from "expo-observe";
import { Ionicons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Animated, AppState, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { BrandMark, ErrorBox, Segmented, Wordmark } from "./src/components";
import { loadAppLockEnabled, saveAppLockEnabled } from "./src/appLock";
import { hapticSelect, hapticSuccess } from "./src/haptics";
import { useOnline } from "./src/network";
import { DOCK_TABS, type IoniconName } from "./src/dock";
import { MOTION } from "./src/motion";
import { useReduceMotion } from "./src/useReduceMotion";
import { SplashIntro } from "./src/SplashIntro";
import { useAppUpdate } from "./src/useAppUpdate";
import { parseDeepLink, routeFromNotificationData, type DeepLinkRoute } from "./src/deeplink";
import { initPushListeners, registerDevicePush } from "./src/push";
import { onSessionRevoked, renewSessionIfNeeded, sessionManager } from "./src/session";
import { ChatScreen } from "./src/screens/ChatScreen";
import { AppHomeScreen } from "./src/screens/AppHomeScreen";
import { AuthScreen } from "./src/screens/AuthScreen";
import { InsightsScreen } from "./src/screens/InsightsScreen";
import { LeaderboardScreen } from "./src/screens/LeaderboardScreen";
import { PortfolioScreen } from "./src/screens/PortfolioScreen";
import { SettingsScreen } from "./src/screens/SettingsScreen";
import { ShellProvider, useShell } from "./src/store";

// Keep the native splash up until the JS intro overlay is ready to
// take over (guarded: no-ops where unsupported, e.g. web).
SplashScreen.preventAutoHideAsync().catch(() => {});

// EAS Observe crash reporting (docs/mobile-tooling.md Tier 1.1):
// unhandled JS errors + native crashes are recorded automatically on
// import and dispatched to the Observe dashboard. Keep every error
// (errorSampleRate 1) while performance metrics stay unsampled at
// beta scale; lower sampleRate later if event volume ever matters.
// No chat content is attached — errors carry stack traces only.
Observe.configure({ errorSampleRate: 1 });

const APP_TABS = DOCK_TABS;

/**
 * Auth gate: a persisted grant (any sign-in flow) restores the shell;
 * otherwise the sign-in screen shows. `sessionManager.ensure()` is the
 * single arbiter — expiry routes back here via `authed=false`.
 */
function useSessionGate(active: boolean, onAuthCancelled?: () => void) {
  const [state, setState] = useState<"loading" | "authed" | "anon">("loading");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // Inactive while the app lock is showing: the stored grant is not
    // read or renewed until the user has unlocked, so a locked app
    // makes no authenticated calls.
    if (!active) return;
    let alive = true;
    sessionManager
      .ensure()
      .then(() => {
        if (alive) setState("authed");
      })
      .catch((e: Error) => {
        if (!alive) return;
        // Auth-bound storage prompt cancelled/refused ("locked"):
        // stay on the lock screen instead of bouncing to sign-in.
        if (e.message === "locked") {
          setState("loading");
          onAuthCancelled?.();
          return;
        }
        setState("anon");
        if (e.message && !/expired|sign in/i.test(e.message)) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [active, onAuthCancelled]);

  // Session-expiry bounce: if the grant lapses between renewals (or is
  // revoked server-side), bounce to sign-in instead of leaving dead
  // error screens up.
  useEffect(() => {
    if (state !== "authed") return;
    const timer = setInterval(() => {
      if (!isGrantLive(sessionManager.peek(), Date.now() / 1000)) {
        void sessionManager.clear();
        setState("anon");
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [state]);

  // Server-side revocation (merge loser, expiry between polls): the
  // API client's terminal-401 hook bounces immediately rather than
  // waiting for the 30s poll above.
  useEffect(() => {
    return onSessionRevoked(() => {
      void sessionManager.clear();
      setState((cur) => (cur === "authed" ? "anon" : cur));
    });
  }, []);

  return {
    state,
    error,
    onAuthed: useCallback(() => setState("authed"), []),
    onSignedOut: useCallback(() => setState("anon"), []),
  };
}

/** Dock glyph with a small scale pulse when its tab becomes active. */
function DockTabIcon({ active, name, color }: { active: boolean; name: IoniconName; color: string }) {
  const reduceMotion = useReduceMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!active || reduceMotion) return;
    const anim = Animated.sequence([
      Animated.timing(scale, {
        toValue: 1.18,
        duration: MOTION.fast,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(scale, {
        toValue: 1,
        duration: MOTION.fast,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [active, reduceMotion, scale]);
  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Ionicons name={name} size={21} color={color} />
    </Animated.View>
  );
}

/** Fixed 40dp circular dock chip; the brand tint cross-fades on
 * selection instead of snapping. overflow hidden forces Android
 * to clip the tint to the radius (device rendered it square). */
function DockChip({ active, children }: { active: boolean; children: React.ReactNode }) {
  const { palette } = useShell();
  const reduceMotion = useReduceMotion();
  const progress = useRef(new Animated.Value(active ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(active ? 1 : 0);
      return;
    }
    const anim = Animated.timing(progress, {
      toValue: active ? 1 : 0,
      duration: MOTION.fast,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    anim.start();
    return () => anim.stop();
  }, [active, progress, reduceMotion]);
  const backgroundColor = progress.interpolate({
    inputRange: [0, 1],
    outputRange: ["rgba(0, 0, 0, 0)", `${palette.brand}26`],
  });
  return (
    <Animated.View
      style={{
        width: 40,
        height: 40,
        borderRadius: 20,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor,
      }}
    >
      {children}
    </Animated.View>
  );
}

function SegmentedToggle() {
  const { mode, setMode } = useShell();
  // Shared Segmented: hug-content sizing (labels never squeeze at
  // font scale) + sliding active pill instead of a snapped swap.
  return (
    <Segmented
      label="Mode"
      options={[
        { value: "chat" as const, label: "Chat" },
        { value: "app" as const, label: "App" },
      ]}
      value={mode}
      onChange={(v) => {
        if (v !== mode) hapticSelect();
        setMode(v);
      }}
    />
  );
}

function Shell({
  onSignedOut,
  onAccountChanged,
}: {
  onSignedOut: () => void;
  onAccountChanged: () => void;
}) {
  const { mode, appScreen, setAppScreen, setMode, setChatPrefill, palette, refreshInboxUnread } = useShell();
  const insets = useSafeAreaInsets();
  // Connectivity (Tier 2): drives the offline banner and pauses
  // badge-poll network calls while offline.
  const online = useOnline();
  // In-app APK update (sideload builds): checked/foregrounded here
  // at shell level so a Settings-started download keeps running
  // while the user navigates; the Settings tab dot advertises it.
  const appUpdate = useAppUpdate();
  const onlineRef = useRef(online);
  onlineRef.current = online;

  // Content crossfade on mode/tab switch (the incoming screen fades
  // in over the switch; visited screens stay mounted underneath).
  const reduceMotion = useReduceMotion();
  const contentFade = useRef(new Animated.Value(1)).current;
  const firstSwitch = useRef(true);
  useEffect(() => {
    if (firstSwitch.current) {
      firstSwitch.current = false;
      return;
    }
    if (reduceMotion) {
      contentFade.setValue(1);
      return;
    }
    contentFade.setValue(0.35);
    const anim = Animated.timing(contentFade, {
      toValue: 1,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [mode, appScreen, contentFade, reduceMotion]);

  // Lazy first mount (mirrors the web Mini App's `visited` pattern):
  // a screen's data loads on its first visit, then stays mounted so
  // mode/screen switches preserve state. Mounting all six up front
  // fired every screen's requests at cold start for no benefit.
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set(["chat"]));
  useEffect(() => {
    const key = mode === "chat" ? "chat" : appScreen;
    setVisited((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, [mode, appScreen]);

  // Deep links + push taps share one apply path: parse → route.
  const applyRoute = useCallback(
    (route: DeepLinkRoute | null) => {
      if (!route) return;
      if (route.mode === "chat") {
        setMode("chat");
        if (route.prefill) setChatPrefill(route.prefill);
      } else {
        setMode("app");
        setAppScreen(route.screen);
      }
    },
    [setMode, setAppScreen, setChatPrefill],
  );

  useEffect(() => {
    const apply = (url: string | null) => applyRoute(parseDeepLink(url));
    void Linking.getInitialURL().then(apply);
    const sub = Linking.addEventListener("url", (e) => apply(e.url));
    return () => sub.remove();
  }, [applyRoute]);

  // Phase 7: register this installation for push on shell mount (the
  // shell only mounts authed), seed the inbox badge, and route taps
  // through the same parser as deep links. All best-effort — push
  // failures never block the shell.
  useEffect(() => {
    void registerDevicePush();
    void refreshInboxUnread();
    let cleanup: (() => void) | null = null;
    let cancelled = false;
    void initPushListeners({
      onTap: (data) => applyRoute(routeFromNotificationData(data)),
      onForeground: () => void refreshInboxUnread(),
    }).then((fn) => {
      if (cancelled) fn();
      else cleanup = fn;
    });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [applyRoute, refreshInboxUnread]);

  // Sliding session renewal: app sessions live 7d server-side but
  // only renew while still live — check every 5 min and on
  // foreground so an actively-used install signs in ~monthly
  // (absolute cap) instead of hourly.
  useEffect(() => {
    void renewSessionIfNeeded();
    const id = setInterval(() => void renewSessionIfNeeded(), 5 * 60_000);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void renewSessionIfNeeded();
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, []);

  // Silent inbox copies (Telegram-linked users, no push since
  // 2026-12-12) never trigger the foreground refresh above, so the
  // badge reconciles on a slow poll while the shell is mounted.
  // Backgrounded: pause the poll entirely (no network churn for a
  // badge nobody can see); foregrounding reconciles immediately.
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (!interval)
        interval = setInterval(() => {
          if (onlineRef.current) void refreshInboxUnread();
        }, 60_000);
    };
    const stop = () => {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
    };
    start();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        if (onlineRef.current) void refreshInboxUnread();
        start();
      } else {
        stop();
      }
    });
    return () => {
      stop();
      sub.remove();
    };
  }, [refreshInboxUnread]);

  // Connectivity return reconciles the badge immediately (the poll
  // itself stays interval-driven; ticks while offline are no-ops).
  const prevOnlineRef = useRef(online);
  useEffect(() => {
    if (online && !prevOnlineRef.current) void refreshInboxUnread();
    prevOnlineRef.current = online;
  }, [online, refreshInboxUnread]);

  return (
    <View style={{ flex: 1, backgroundColor: palette.bg, paddingTop: insets.top }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingVertical: 10,
          backgroundColor: palette.surface,
          borderBottomWidth: 1,
          borderBottomColor: palette.surface2,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9, flex: 1, minWidth: 0, marginRight: 12 }}>
          <BrandMark size={32} />
          {/* Baked-image wordmark: live Text ellipsized on Android
              at every site (device reports). flexShrink keeps the
              toggle on-screen at narrow widths / large font scales
              (images scale down instead of pushing it off). */}
          <Wordmark size={18} style={{ flexShrink: 1, minWidth: 0 }} />
        </View>
        <SegmentedToggle />
      </View>

      {!online ? (
        <View
          style={{
            backgroundColor: palette.surface2,
            paddingVertical: 6,
            paddingHorizontal: 16,
            alignItems: "center",
          }}
        >
          <Text style={{ color: palette.hint, fontFamily: "Inter", fontSize: 12, fontWeight: "600" }}>
            {"You're offline — showing the last loaded content"}
          </Text>
        </View>
      ) : null}

      {/* Visited modes/screens stay mounted: switching preserves chat
          scroll, drafts, and loaded state (spec §3.1) — but a screen
          only mounts (and loads) on its first visit. */}
      <Animated.View style={{ flex: 1, opacity: contentFade }}>
      <View style={{ flex: 1, display: mode === "chat" ? "flex" : "none" }}>
        {visited.has("chat") ? <ChatScreen /> : null}
      </View>
      <View style={{ flex: 1, display: mode === "app" ? "flex" : "none" }}>
        <View style={{ display: appScreen === "home" ? "flex" : "none", flex: 1 }}>
          {visited.has("home") ? <AppHomeScreen /> : null}
        </View>
        <View style={{ display: appScreen === "insights" ? "flex" : "none", flex: 1 }}>
          {visited.has("insights") ? <InsightsScreen /> : null}
        </View>
        <View style={{ display: appScreen === "portfolio" ? "flex" : "none", flex: 1 }}>
          {visited.has("portfolio") ? <PortfolioScreen /> : null}
        </View>
        <View style={{ display: appScreen === "leaderboard" ? "flex" : "none", flex: 1 }}>
          {visited.has("leaderboard") ? <LeaderboardScreen /> : null}
        </View>
        <View style={{ display: appScreen === "settings" ? "flex" : "none", flex: 1 }}>
          {visited.has("settings") ? (
            <SettingsScreen onSignedOut={onSignedOut} onAccountChanged={onAccountChanged} appUpdate={appUpdate} />
          ) : null}
        </View>
      </View>
      </Animated.View>

      {mode === "app" ? (
        <View style={{ paddingHorizontal: 14, paddingBottom: insets.bottom + 10, paddingTop: 4 }}>
        <View
          style={{
            flexDirection: "row",
            backgroundColor: palette.surface,
            borderRadius: 26,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: palette.surface2,
            paddingVertical: 6,
            shadowColor: "#000",
            shadowOpacity: 0.16,
            shadowRadius: 16,
            shadowOffset: { width: 0, height: 6 },
            elevation: 12,
          }}
        >
          {APP_TABS.map((t) => {
            const active = appScreen === t.screen;
            const color = active ? palette.brandOnTint : palette.hint;
            return (
              <Pressable
                key={t.screen}
                accessibilityRole="tab"
                accessibilityLabel={t.label}
                accessibilityState={{ selected: active }}
                onPress={() => {
                  if (!active) hapticSelect();
                  setAppScreen(t.screen);
                }}
                style={{ flex: 1, alignItems: "center" }}
              >
                <View style={{ alignItems: "center", gap: 3 }}>
                  {/* Fixed 40dp icon chip as the active indicator: shape
                      is identical for every tab (the old content-sized
                      pill morphing per label overflowed its cell on
                      narrow screens and read as a blob in dark mode).
                      The label sits below at full cell width. */}
                  {/* Dot lives OUTSIDE DockChip: its overflow-hidden
                      radius clip would sever the -2/-4 corner dot. */}
                  <View style={{ position: "relative" }}>
                    <DockChip active={active}>
                      <DockTabIcon active={active} name={active ? t.iconActive : t.icon} color={color} />
                    </DockChip>
                    {t.screen === "settings" && appUpdate.manifest ? (
                      <View
                        accessibilityLabel="App update available in Settings"
                        style={{
                          position: "absolute",
                          top: -2,
                          right: -4,
                          width: 10,
                          height: 10,
                          borderRadius: 999,
                          backgroundColor: palette.brand,
                        }}
                      />
                    ) : null}
                  </View>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.3}
                    style={{ color, fontFamily: "Inter", fontWeight: active ? "800" : "600", fontSize: 10, paddingRight: 2 }}
                  >
                    {t.label}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * App-lock screen (opt-in, Settings > Account management): shown on
 * cold start and whenever the app returns from the background while
 * locked. There is deliberately NO biometric prompt here: tapping
 * Unlock (or the nonce-gated auto-fire below) activates the session
 * gate, whose SecureStore read is auth-bound and produces the OS
 * prompt exactly once (requireAuthentication, see storage.ts).
 * Cancelling that prompt lands back here via the gate's locked
 * signal, with the auto-fire consumed so it never prompt-loops.
 * The recovery action discards the session instead of resuming it,
 * so it can never be a lock bypass — worst case the user signs in.
 */
function LockScreen({
  onUnlock,
  autoFire,
  onAutoFire,
}: {
  onUnlock: () => void;
  autoFire: boolean;
  onAutoFire: () => void;
}) {
  const { palette } = useShell();
  const [busy, setBusy] = useState(false);
  const promptedRef = useRef(false);

  useEffect(() => {
    if (!autoFire || promptedRef.current || AppState.currentState !== "active") return;
    promptedRef.current = true;
    onAutoFire();
    onUnlock();
  }, [autoFire, onAutoFire, onUnlock]);

  const recover = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    await saveAppLockEnabled(false);
    try {
      await sessionManager.clear();
    } catch {
      /* grant may already be gone — sign-in screen is the destination either way */
    }
    setBusy(false);
    onUnlock();
  }, [busy, onUnlock]);

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: palette.bg,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        gap: 12,
      }}
    >
      <BrandMark size={72} />
      <Text
        style={{
          color: palette.text,
          fontFamily: "Inter",
          fontSize: 20,
          fontWeight: "800",
          textAlign: "center",
        }}
      >
        StrideBot is locked
      </Text>
      <Text
        style={{
          color: palette.hint,
          fontFamily: "Inter",
          fontSize: 14,
          lineHeight: 20,
          textAlign: "center",
        }}
      >
        Use Face ID, fingerprint, or your device passcode to continue.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Unlock StrideBot"
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={onUnlock}
        style={({ pressed }) => ({
          backgroundColor: palette.brand,
          borderRadius: 12,
          paddingVertical: 12,
          paddingHorizontal: 22,
          marginTop: 8,
          opacity: pressed || busy ? 0.75 : 1,
        })}
      >
        <Text style={{ color: palette.brandInk, fontFamily: "Inter", fontWeight: "800", fontSize: 15 }}>
          Unlock
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Locked out? Sign in again"
        disabled={busy}
        onPress={() => void recover()}
        style={({ pressed }) => ({
          paddingVertical: 9,
          paddingHorizontal: 14,
          opacity: pressed || busy ? 0.7 : 1,
        })}
      >
        <Text
          style={{
            color: palette.brandOnTint,
            fontFamily: "Inter",
            fontWeight: "700",
            fontSize: 13,
            textDecorationLine: "underline",
          }}
        >
          Locked out? Sign in again
        </Text>
      </Pressable>
    </View>
  );
}

function Root() {
  // App lock (opt-in): preference loads first; while locked (or still
  // loading the preference) the session gate stays inactive so no
  // grant is read and no authenticated call fires behind the lock.
  const [lockReady, setLockReady] = useState(false);
  const [, setLockEnabled] = useState(false);
  const [locked, setLocked] = useState(false);
  // Auto-fire nonce: incremented once per genuine foreground return
  // (and once on cold start) so the lock screen prompts exactly once
  // per episode; a cancelled prompt consumes it (no prompt loop).
  const [autoUnlockNonce, setAutoUnlockNonce] = useState(0);
  const [autoUnlockConsumed, setAutoUnlockConsumed] = useState(0);
  useEffect(() => {
    let alive = true;
    loadAppLockEnabled().then((enabled) => {
      if (!alive) return;
      setLockEnabled(enabled);
      setLocked(enabled);
      if (enabled) setAutoUnlockNonce(1);
      setLockReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  // Lock the moment the app backgrounds (also covers the OS
  // app-switcher snapshot). The preference is re-read on each
  // transition rather than cached, so toggling the lock in Settings
  // takes effect on the very next cycle without a remount. The
  // auto-fire nonce is only bumped on the foreground RETURN (never
  // while backgrounding, where a prompt attempt would be doomed).
  useEffect(() => {
    if (!lockReady) return;
    let prevState = AppState.currentState;
    const sub = AppState.addEventListener("change", (state) => {
      const wasBackground = prevState === "background";
      prevState = state;
      if (state === "background") {
        void loadAppLockEnabled().then((enabled) => {
          setLockEnabled(enabled);
          if (enabled) setLocked(true);
        });
      } else if (state === "active" && wasBackground) {
        void loadAppLockEnabled().then((enabled) => {
          setLockEnabled(enabled);
          if (enabled) {
            setLocked(true);
            setAutoUnlockNonce((n) => n + 1);
          }
        });
      }
    });
    return () => sub.remove();
  }, [lockReady]);
  const handleAuthCancelled = useCallback(() => {
    setLocked(true);
  }, []);
  const gate = useSessionGate(lockReady && !locked, handleAuthCancelled);
  const { palette, resolvedTheme } = useShell();
  const insets = useSafeAreaInsets();
  // Bumped when a flow adopts a different canonical's session
  // (Telegram link / merge): remounting the shell refetches every
  // screen as the new account instead of serving the old one's data.
  // Draft/theme live in ShellProvider above, so they survive.
  const [accountEpoch, setAccountEpoch] = useState(0);
  const onAccountChanged = useCallback(() => setAccountEpoch((n) => n + 1), []);
  const [introDone, setIntroDone] = useState(false);
  // Inter (variable) is the app font (chat readability pass); hold
  // the native splash until it loads so text never flashes in the
  // fallback face. A load error falls through to the system font.
  const [fontsLoaded, fontError] = useFonts({
    Inter: require("./assets/fonts/InterVariable.ttf"),
  });

  // Hand off from the native splash to the JS intro overlay as soon as
  // the session gate resolves. The intro's animation only starts once
  // the native splash has actually hidden (`nativeSplashHidden`), so
  // the two brand marks never overlap mid-handoff (device report:
  // double logo + clipped wordmark during the splash exit).
  const [nativeSplashHidden, setNativeSplashHidden] = useState(false);
  const hideStartedRef = useRef(false);
  const hideNativeSplash = useCallback(async () => {
    if (hideStartedRef.current) return;
    hideStartedRef.current = true;
    try {
      await SplashScreen.hideAsync();
    } catch {
      /* unsupported (web) — treat as hidden */
    }
    setNativeSplashHidden(true);
  }, []);
  useEffect(() => {
    if (gate.state !== "loading" && (fontsLoaded || fontError)) void hideNativeSplash();
  }, [gate.state, fontsLoaded, fontError, hideNativeSplash]);
  // Safety net: a hung font load / gate must never leave the native
  // splash covering the app forever.
  useEffect(() => {
    const id = setTimeout(() => void hideNativeSplash(), 3000);
    return () => clearTimeout(id);
  }, [hideNativeSplash]);

  const handleUnlock = useCallback(() => {
    hapticSuccess();
    setLocked(false);
  }, []);
  const handleAutoFire = useCallback(() => {
    setAutoUnlockConsumed(autoUnlockNonce);
  }, [autoUnlockNonce]);

  const content =
    locked && lockReady ? (
      <LockScreen
        onUnlock={handleUnlock}
        autoFire={autoUnlockNonce > autoUnlockConsumed && introDone}
        onAutoFire={handleAutoFire}
      />
    ) : gate.state === "loading" ? (
      <View style={{ flex: 1, backgroundColor: palette.bg, alignItems: "center", justifyContent: "center" }}>
        {/* Baked-image wordmark: live Text ellipsized to "Stri..B..."
            on Android here (device report — behind the unlock
            prompt and on plain cold starts). */}
        <Wordmark size={20} />
        {gate.error ? <ErrorBox message={gate.error} /> : null}
      </View>
    ) : gate.state === "authed" ? (
      <Shell key={accountEpoch} onSignedOut={gate.onSignedOut} onAccountChanged={onAccountChanged} />
    ) : (
      <View style={{ flex: 1, backgroundColor: palette.bg, paddingTop: insets.top + 24 }}>
        <AuthScreen onAuthed={gate.onAuthed} />
      </View>
    );

  return (
    <>
      <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
      {content}
      {!introDone ? <SplashIntro started={nativeSplashHidden} onDone={() => setIntroDone(true)} /> : null}
    </>
  );
}

export default function App() {
  return (
    <ObserveRoot>
      <SafeAreaProvider>
        <ShellProvider>
          <Root />
        </ShellProvider>
      </SafeAreaProvider>
    </ObserveRoot>
  );
}
