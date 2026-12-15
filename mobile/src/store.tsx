import type { InboxResponse } from "@stridebot/contract/types";
import { PALETTES, resolveTheme, type Palette, type ThemeChoice } from "@stridebot/contract/theme";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, useColorScheme } from "react-native";
import { api } from "./api";
import { MOTION } from "./motion";
import { useReduceMotion } from "./useReduceMotion";
import { APP_SCREENS, type AppScreen } from "./deeplink";
import { syncPushBadge } from "./push";
import { createDebounced } from "./debounce";
import { loadUiState, saveUiState } from "./storage";

export type ShellMode = "chat" | "app";

interface ShellState {
  mode: ShellMode;
  setMode: (m: ShellMode) => void;
  appScreen: AppScreen;
  setAppScreen: (s: AppScreen) => void;
  /** Chat draft — persisted so a mode switch or restart never eats typing. */
  chatDraft: string;
  setChatDraft: (t: string) => void;
  /** Unread inbox count (Phase 7 badge). Refreshed from the inbox API. */
  inboxUnread: number;
  refreshInboxUnread: () => Promise<void>;
  /** Deep-link prefill consumes once. */
  chatPrefill: string | null;
  setChatPrefill: (t: string | null) => void;
  /** Per-screen scroll offsets (restored after cold restart). */
  scrollOffset: (key: string) => number;
  saveScrollOffset: (key: string, offset: number) => void;
  themeChoice: ThemeChoice;
  setThemeChoice: (t: ThemeChoice) => void;
  /** Adopt the backend-persisted theme (bootstrap) when this install
   * has no local pick yet — mirrors the web Mini App exactly. No-op
   * once the user (or a prior local save) has chosen. */
  adoptBackendTheme: (t: ThemeChoice) => void;
  palette: Palette;
  resolvedTheme: "dark" | "light";
}

const ShellContext = createContext<ShellState | null>(null);

export function ShellProvider({ children }: { children: React.ReactNode }) {
  const systemDark = useColorScheme() === "dark";
  const [mode, setModeState] = useState<ShellMode>("chat");
  const [appScreen, setAppScreenState] = useState<AppScreen>("home");
  const [chatDraft, setChatDraftState] = useState("");
  const [chatPrefill, setChatPrefill] = useState<string | null>(null);
  const [inboxUnread, setInboxUnread] = useState(0);
  const [themeChoice, setThemeChoiceState] = useState<ThemeChoice>("system");
  const scrollRef = useRef<Record<string, number>>({});
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Keys the user has already changed this launch. Hydration (async)
  // must not clobber a change made while it was in flight.
  const touchedRef = useRef<Set<string>>(new Set());
  // True once a theme was picked on this install (previously saved or
  // chosen now) — gates backend-theme adoption, mirroring web's
  // hasStoredTheme().
  const themePickedRef = useRef(false);

  // Hydrate persisted UI state once (first launch follows system theme).
  useEffect(() => {
    let alive = true;
    loadUiState().then((saved) => {
      if (!alive) return;
      const touched = touchedRef.current;
      if (!touched.has("mode") && (saved.mode === "chat" || saved.mode === "app")) setModeState(saved.mode);
      // Validate against the live screen list: a persisted "inbox"
      // (removed tab) or any junk value must fall back to home, not
      // restore a screen the shell no longer renders.
      if (!touched.has("appScreen") && saved.appScreen && (APP_SCREENS as string[]).includes(saved.appScreen))
        setAppScreenState(saved.appScreen as AppScreen);
      if (!touched.has("chatDraft") && typeof saved.chatDraft === "string") setChatDraftState(saved.chatDraft);
      if (!touched.has("scrollOffsets") && saved.scrollOffsets) scrollRef.current = saved.scrollOffsets;
      if (saved.themeChoice === "dark" || saved.themeChoice === "light" || saved.themeChoice === "system") {
        themePickedRef.current = true;
        if (!touched.has("themeChoice")) setThemeChoiceState(saved.themeChoice);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const setMode = useCallback((m: ShellMode) => {
    touchedRef.current.add("mode");
    setModeState(m);
    void saveUiState({ mode: m });
  }, []);
  const setAppScreen = useCallback((s: AppScreen) => {
    touchedRef.current.add("appScreen");
    setAppScreenState(s);
    void saveUiState({ appScreen: s });
  }, []);
  const persistDraft = useRef(createDebounced((t: string) => void saveUiState({ chatDraft: t }), 300));
  const setChatDraft = useCallback((t: string) => {
    touchedRef.current.add("chatDraft");
    setChatDraftState(t);
    // Debounced persistence: state is instant, storage writes (each a
    // read-modify-write) coalesce instead of firing per keystroke.
    persistDraft.current(t);
  }, []);
  const setThemeChoice = useCallback((t: ThemeChoice) => {
    touchedRef.current.add("themeChoice");
    themePickedRef.current = true;
    setThemeChoiceState(t);
    void saveUiState({ themeChoice: t });
    // Sync the backend `ui_theme` preference (same POST the web Mini
    // App makes) so the choice follows the account across surfaces.
    // Fire-and-forget: the local choice applies even if this fails.
    void api("/api/miniapp/settings", { method: "POST", body: JSON.stringify({ theme: t }) }).catch(() => {});
  }, []);
  const adoptBackendTheme = useCallback((t: ThemeChoice) => {
    if (themePickedRef.current || touchedRef.current.has("themeChoice")) return;
    setThemeChoiceState(t);
  }, []);

  const scrollOffset = useCallback((key: string) => scrollRef.current[key] ?? 0, []);
  const saveScrollOffset = useCallback((key: string, offset: number) => {
    touchedRef.current.add("scrollOffsets");
    scrollRef.current = { ...scrollRef.current, [key]: offset };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void saveUiState({ scrollOffsets: scrollRef.current });
    }, 400);
  }, []);

  // Badge source of truth is the server unread_count; failures keep the
  // last known value (the next mount/refresh reconciles).
  const refreshInboxUnread = useCallback(async () => {
    try {
      const res = await api<InboxResponse>("/api/miniapp/inbox?limit=1");
      const count = typeof res.unread_count === "number" ? res.unread_count : 0;
      setInboxUnread(count);
      void syncPushBadge(count);
    } catch {
      // Offline / expired session: keep the last count.
    }
  }, []);

  const resolvedTheme = resolveTheme(themeChoice, systemDark);
  const palette = useMemo(() => PALETTES[resolvedTheme], [resolvedTheme]);

  // Theme transition: palette colors swap instantly on a
  // light<->dark change (every consumer reads static palette
  // styles), so mask the snap with a short crossfade dip of
  // the whole tree — same language as the screen-switch fade.
  // Covers picker changes and OS dark-mode flips alike.
  const reduceMotion = useReduceMotion();
  const themeFade = useRef(new Animated.Value(1)).current;
  const prevResolvedRef = useRef(resolvedTheme);
  useEffect(() => {
    if (prevResolvedRef.current === resolvedTheme) return;
    prevResolvedRef.current = resolvedTheme;
    if (reduceMotion) {
      themeFade.setValue(1);
      return;
    }
    themeFade.setValue(0.3);
    const anim = Animated.timing(themeFade, {
      toValue: 1,
      duration: MOTION.slow,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [resolvedTheme, reduceMotion, themeFade]);

  // Memoized: a fresh object per render made EVERY useShell()
  // consumer re-render on any field change (chatDraft keystrokes,
  // 60s badge polls) — including memoized chat rows and hidden
  // visited screens. All callbacks above are already stable.
  const value: ShellState = useMemo(
    () => ({
      mode,
      setMode,
      appScreen,
      setAppScreen,
      chatDraft,
      setChatDraft,
      inboxUnread,
      refreshInboxUnread,
      chatPrefill,
      setChatPrefill,
      scrollOffset,
      saveScrollOffset,
      themeChoice,
      setThemeChoice,
      adoptBackendTheme,
      palette,
      resolvedTheme,
    }),
    [
      mode,
      setMode,
      appScreen,
      setAppScreen,
      chatDraft,
      setChatDraft,
      inboxUnread,
      refreshInboxUnread,
      chatPrefill,
      setChatPrefill,
      scrollOffset,
      saveScrollOffset,
      themeChoice,
      setThemeChoice,
      adoptBackendTheme,
      palette,
      resolvedTheme,
    ],
  );
  return (
    <ShellContext.Provider value={value}>
      <Animated.View style={{ flex: 1, opacity: themeFade }}>{children}</Animated.View>
    </ShellContext.Provider>
  );
}

export function useShell(): ShellState {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell outside ShellProvider");
  return ctx;
}
