import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useCallback, useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable } from "react-native";
import { BrandMark, Wordmark } from "./components";
import { shouldSkipIntro, splashTimeline } from "./splash";
import { useShell } from "./store";

const INTRO_SHOWN_KEY = "stridebot.introShownAt";

/**
 * Launch animation overlay (Phase 8 visual pass): the brand mark
 * scales in, the wordmark rises, the tagline fades, then the whole
 * overlay dissolves into the app. Runs once per cold start over the
 * native splash hand-off; tap skips; reduced-motion collapses it to a
 * single short fade. Pure timeline math lives in splash.ts.
 */
export function SplashIntro({ started = true, onDone }: { started?: boolean; onDone: () => void }) {
  const { palette } = useShell();
  const markOpacity = useRef(new Animated.Value(0)).current;
  const markScale = useRef(new Animated.Value(0.72)).current;
  const wordOpacity = useRef(new Animated.Value(0)).current;
  const wordY = useRef(new Animated.Value(14)).current;
  const tagOpacity = useRef(new Animated.Value(0)).current;
  const exitOpacity = useRef(new Animated.Value(1)).current;
  const sequenceRef = useRef<Animated.CompositeAnimation | null>(null);
  const finishedRef = useRef(false);
  const launchedRef = useRef(false);
  // Mount generation: cleanup invalidates in-flight launches, and a
  // remount (StrictMode dev) gets a fresh generation that can launch
  // again instead of inheriting a permanently-cancelled flag.
  const genRef = useRef(0);
  // Latest onDone via ref: launch() is pointer-stable (useCallback [])
  // and must not capture a stale closure.
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  // The sequence only starts once the native splash has handed off
  // (`started`), so the native icon and the JS brand mark never
  // overlap; a fallback timer launches it anyway if the hand-off
  // signal never arrives (hung hideAsync must not freeze launch).
  const launch = useCallback(async () => {
    if (launchedRef.current || finishedRef.current) return;
    launchedRef.current = true;
    const gen = genRef.current;
    const finish = () => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      onDoneRef.current();
    };
    const reduced = await AccessibilityInfo.isReduceMotionEnabled().catch(() => false);
    if (gen !== genRef.current || finishedRef.current) return;
    // Reloads (Expo Go tunnel drops, Fast Refresh) must not replay
    // the full intro every time — splash/blank flicker. If the intro
    // already showed moments ago on this install, skip straight to
    // the app; otherwise stamp now (before animating, so a reload
    // mid-intro also counts as shown).
    try {
      const last = Number(await AsyncStorage.getItem(INTRO_SHOWN_KEY));
      if (gen !== genRef.current) return;
      if (shouldSkipIntro(Number.isFinite(last) && last > 0 ? last : null, Date.now())) {
        finish();
        return;
      }
      await AsyncStorage.setItem(INTRO_SHOWN_KEY, String(Date.now()));
    } catch {
      /* storage unavailable: play the intro */
    }
    if (gen !== genRef.current || finishedRef.current) return;
    const t = splashTimeline(reduced);
    const easeOut = Easing.out(Easing.cubic);
    const entrances = Animated.parallel([
      Animated.timing(markOpacity, { toValue: 1, duration: t.markIn, easing: easeOut, useNativeDriver: true }),
      Animated.timing(markScale, { toValue: 1, duration: t.markIn, easing: Easing.out(Easing.back(1.6)), useNativeDriver: true }),
      Animated.sequence([
        Animated.delay(t.wordmarkDelay),
        Animated.parallel([
          Animated.timing(wordOpacity, { toValue: 1, duration: t.wordmarkIn, easing: easeOut, useNativeDriver: true }),
          Animated.timing(wordY, { toValue: 0, duration: t.wordmarkIn, easing: easeOut, useNativeDriver: true }),
        ]),
      ]),
      Animated.sequence([
        Animated.delay(t.taglineDelay),
        Animated.timing(tagOpacity, { toValue: 1, duration: t.taglineIn, easing: easeOut, useNativeDriver: true }),
      ]),
    ]);
    const holdMs = Math.max(0, t.total - t.exit - (t.taglineDelay + t.taglineIn));
    sequenceRef.current = Animated.sequence([
      entrances,
      Animated.delay(holdMs),
      Animated.timing(exitOpacity, { toValue: 0, duration: t.exit, easing: Easing.in(Easing.cubic), useNativeDriver: true }),
    ]);
    sequenceRef.current.start(({ finished }) => {
      if (finished && gen === genRef.current) finish();
    });
    // Animated values are stable refs; onDone is a parent setState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mount/fallback effect declared FIRST so its generation bump +
  // launched reset run before the started-effect on every (re)mount.
  useEffect(() => {
    genRef.current += 1;
    launchedRef.current = false;
    const id = setTimeout(() => void launch(), 1500);
    return () => {
      genRef.current += 1;
      launchedRef.current = false;
      clearTimeout(id);
      sequenceRef.current?.stop();
    };
  }, [launch]);

  useEffect(() => {
    if (started) void launch();
  }, [started, launch]);

  const skip = () => {
    if (finishedRef.current) return;
    sequenceRef.current?.stop();
    markOpacity.setValue(1);
    markScale.setValue(1);
    wordOpacity.setValue(1);
    wordY.setValue(0);
    tagOpacity.setValue(1);
    exitOpacity.setValue(0);
    finishedRef.current = true;
    onDone();
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Skip intro"
      onPress={skip}
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 50 }}
    >
      <Animated.View
        style={{
          flex: 1,
          backgroundColor: palette.bg,
          alignItems: "center",
          justifyContent: "center",
          opacity: exitOpacity,
        }}
      >
        <Animated.View
          accessibilityElementsHidden
          style={{
            marginBottom: 22,
            opacity: markOpacity,
            transform: [{ scale: markScale }],
          }}
        >
          <BrandMark size={84} />
        </Animated.View>
        {/* Baked-image wordmark (see Wordmark): live Text at weight
            900 ellipsized on Android ("Stride…", then "Stri..B...")
            through the whole launch animation (device reports). */}
        <Animated.View
          accessibilityElementsHidden
          style={{
            opacity: wordOpacity,
            transform: [{ translateY: wordY }],
          }}
        >
          <Wordmark size={36} />
        </Animated.View>
        <Animated.Text
          accessibilityElementsHidden
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={{ color: palette.hint, fontFamily: "Inter", fontSize: 15, marginTop: 10, opacity: tagOpacity, paddingRight: 4 }}
        >
          Markets, alerts & briefs — in chat.
        </Animated.Text>
      </Animated.View>
    </Pressable>
  );
}
