import { Ionicons } from "@expo/vector-icons";
import type { Palette } from "@stridebot/contract/theme";
import React, { useCallback, useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { entranceDelay, MOTION, segmentedPillTarget, type PillLayout } from "./motion";
import { useReduceMotion } from "./useReduceMotion";
import { useShell } from "./store";

/**
 * Mount entrance: fade + slight rise, staggered by `index`.
 * Reduced-motion users get the content immediately (no animation).
 * Mount-only by design — list recycling must not replay it.
 */
export function FadeIn({
  index = 0,
  style,
  children,
}: {
  index?: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const reduceMotion = useReduceMotion();
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(1);
      return;
    }
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: MOTION.base,
      delay: entranceDelay(index),
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [index, progress, reduceMotion]);
  if (reduceMotion) return <View style={style}>{children}</View>;
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: progress,
          transform: [
            {
              translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** The Telegram brand artwork (dark disc + green S/chart), circular-cropped. */
export function BrandMark({ size }: { size: number }) {
  return (
    <Image
      source={require("../assets/stridebot-logo.png")}
      style={{ width: size, height: size, borderRadius: size / 2 }}
      resizeMode="cover"
      accessibilityElementsHidden
    />
  );
}

// Baked wordmark halves (Inter Black on transparent, generated at
// 90px/900 with outer safety padding): stride 564x212, bot 322x212.
const WORDMARK_STRIDE_ASPECT = 2.6604;
const WORDMARK_BOT_ASPECT = 1.5189;

/**
 * Brand wordmark as tinted glyph images, NOT live Text. On Android
 * the weight-900 custom-font Text measure/layout path mis-sized
 * the wordmark and ellipsized it ("Stride…", then "Stri..B..."
 * with sibling spans — device reports; a paddingRight guard once
 * only papered over final-glyph clipping). Images render
 * identically on every platform; the white glyphs take the theme
 * text color ("Stride") and brand teal ("Bot") via tintColor.
 */
export function Wordmark({ size = 20, style }: { size?: number; style?: StyleProp<ViewStyle> }) {
  const { palette } = useShell();
  return (
    <View accessible accessibilityLabel="StrideBot" style={[{ flexDirection: "row", alignItems: "center" }, style]}>
      <Image
        source={require("../assets/wordmark-stride.png")}
        accessibilityElementsHidden
        resizeMode="contain"
        tintColor={palette.text}
        style={{ width: size * WORDMARK_STRIDE_ASPECT, height: size }}
      />
      <Image
        source={require("../assets/wordmark-bot.png")}
        accessibilityElementsHidden
        resizeMode="contain"
        tintColor={palette.brand}
        style={{ width: size * WORDMARK_BOT_ASPECT, height: size }}
      />
    </View>
  );
}

export function useStyles() {
  const { palette } = useShell();
  // StyleSheet.create per call rebuilt every stylesheet on every
  // render of every consumer (rows included); palette identity is
  // stable per theme, so memoize on it.
  return React.useMemo(() => makeStyles(palette), [palette]);
}

function makeStyles(p: Palette) {
  const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.bg },
    pad: { padding: 16, gap: 14 },
    title: { color: p.text, fontFamily: "Inter", fontSize: 22, fontWeight: "800" },
    sectionTitle: { color: p.text, fontFamily: "Inter", fontSize: 16, fontWeight: "700", marginTop: 6 },
    body: { color: p.text, fontFamily: "Inter", fontSize: 15, lineHeight: 22 },
    hint: { color: p.hint, fontFamily: "Inter", fontSize: 13 },
    card: {
      backgroundColor: p.surface,
      borderRadius: 14,
      padding: 14,
      gap: 6,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: p.surface2,
    },
    row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
    primaryBtn: {
      backgroundColor: p.brand,
      borderRadius: 12,
      paddingVertical: 12,
      paddingHorizontal: 16,
      alignItems: "center",
    },
    // paddingRight on intrinsic-width bold labels: Android clips
    // the last glyph at the TextView bounds (device report).
    primaryBtnText: { color: p.brandInk, fontFamily: "Inter", fontWeight: "800", fontSize: 15, paddingRight: 4 },
    ghostBtn: {
      borderRadius: 12,
      paddingVertical: 11,
      paddingHorizontal: 16,
      alignItems: "center",
      borderWidth: 1,
      borderColor: p.surface2,
      backgroundColor: p.surface,
    },
    ghostBtnText: { color: p.brandOnTint, fontFamily: "Inter", fontWeight: "700", fontSize: 15, paddingRight: 4 },
    input: {
      backgroundColor: p.surface,
      color: p.text,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: p.surface2,
      paddingHorizontal: 14,
      paddingVertical: 11,
      fontFamily: "Inter",
      fontSize: 15,
    },
    gain: { color: p.gain, fontFamily: "Inter", fontWeight: "700" },
    loss: { color: p.loss, fontFamily: "Inter", fontWeight: "700" },
    errorBox: {
      backgroundColor: p.surface,
      borderRadius: 12,
      padding: 14,
      borderLeftWidth: 4,
      borderLeftColor: p.loss,
    },
  });
  return styles;
}

export function ScreenScroll({
  refreshing,
  onRefresh,
  children,
  scrollKey,
}: {
  refreshing?: boolean;
  onRefresh?: () => void;
  children: React.ReactNode;
  scrollKey?: string;
}) {
  const styles = useStyles();
  const { palette, scrollOffset, saveScrollOffset } = useShell();
  // Callback-ref storage: ScrollView's ref type differs between
  // react-native and react-native-web (class vs DOM instance), so we
  // keep whatever node the platform hands us and only call scrollTo.
  const scrollNodeRef = useRef<{ scrollTo: (o: { y: number; animated?: boolean }) => void } | null>(null);
  const restoredRef = useRef(false);
  const getOffset = useRef(scrollOffset);
  getOffset.current = scrollOffset;
  // Restore the cold-restart position exactly once, on mount. (An
  // inline ref callback re-runs on every render — new function identity
  // detaches/attaches the ref — and repeatedly snapping back to the
  // saved offset fought the user's own scrolling.)
  useEffect(() => {
    if (!scrollKey || restoredRef.current) return;
    restoredRef.current = true;
    const y = getOffset.current(scrollKey);
    if (y <= 0) return;
    const timer = setTimeout(() => scrollNodeRef.current?.scrollTo({ y, animated: false }), 50);
    return () => clearTimeout(timer);
  }, [scrollKey]);
  return (
    <ScrollView
      ref={(node) => {
        scrollNodeRef.current = node as typeof scrollNodeRef.current;
      }}
      style={styles.screen}
      contentContainerStyle={styles.pad}
      keyboardShouldPersistTaps="handled"
      onScroll={(e) => {
        if (scrollKey) saveScrollOffset(scrollKey, e.nativeEvent.contentOffset.y);
      }}
      scrollEventThrottle={120}
      refreshControl={
        onRefresh ? (
          <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={palette.brand} />
        ) : undefined
      }
    >
      {children}
    </ScrollView>
  );
}

export function LoadingView({ label = "Loading…" }: { label?: string }) {
  const styles = useStyles();
  const { palette } = useShell();
  return (
    <FadeIn index={0}>
      <View style={[styles.pad, { alignItems: "center", marginTop: 40 }]}>
        <ActivityIndicator color={palette.brand} />
        <Text style={styles.hint}>{label}</Text>
      </View>
    </FadeIn>
  );
}

export function ErrorBox({ message }: { message: string }) {
  const styles = useStyles();
  return (
    <View style={styles.errorBox}>
      <Text style={styles.body}>{message}</Text>
    </View>
  );
}

/** Shared notice banner (was duplicated verbatim in Wallet + Settings). */
export function NoticeBanner({ message }: { message: string }) {
  const { palette } = useShell();
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 8,
        alignItems: "flex-start",
        backgroundColor: palette.surface2,
        borderLeftWidth: 3,
        borderLeftColor: palette.brand,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
      }}
    >
      <Ionicons name="information-circle-outline" size={17} color={palette.brandOnTint} style={{ marginTop: 1 }} />
      <Text style={{ flex: 1, color: palette.text, fontFamily: "Inter", fontSize: 13, lineHeight: 18 }}>{message}</Text>
    </View>
  );
}

export function PrimaryButton({
  label,
  onPress,
  disabled,
  danger = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** Loss-red fill for destructive confirms (e.g. account deletion). */
  danger?: boolean;
  /** Maestro/E2E target id (mobile/.maestro flows). */
  testID?: string;
}) {
  const styles = useStyles();
  const { palette } = useShell();
  return (
    <Pressable
      testID={testID}
      style={({ pressed }) => [
        styles.primaryBtn,
        danger && { backgroundColor: palette.loss },
        pressed && !disabled ? { opacity: 0.85 } : null,
        disabled && { opacity: 0.5 },
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityState={{ disabled: disabled ?? false }}
    >
      <Text style={[styles.primaryBtnText, danger && { color: palette.bg }]}>{label}</Text>
    </Pressable>
  );
}

export function GhostButton({
  label,
  onPress,
  disabled,
  danger = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** Loss-red tint for destructive entries (e.g. “Delete my account…”). */
  danger?: boolean;
}) {
  const styles = useStyles();
  const { palette } = useShell();
  return (
    <Pressable
      style={({ pressed }) => [
        styles.ghostBtn,
        danger && { borderColor: palette.loss },
        pressed && !disabled ? { opacity: 0.75 } : null,
        disabled && { opacity: 0.5 },
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityState={{ disabled: disabled ?? false }}
    >
      <Text style={[styles.ghostBtnText, danger && { color: palette.loss }]}>{label}</Text>
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label?: string }) {
  const styles = useStyles();
  const { label, style, ...rest } = props;
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={styles.hint}>{label}</Text> : null}
      <TextInput style={[styles.input, style]} placeholderTextColor={styles.hint.color as string} {...rest} />
    </View>
  );
}

export function ChangeText({ value }: { value: number | null | undefined }) {
  const styles = useStyles();
  if (value == null) return <Text style={styles.hint}>—</Text>;
  const arrow = value >= 0 ? "▲" : "▼";
  return (
    <Text style={value >= 0 ? styles.gain : styles.loss}>
      {arrow} {value >= 0 ? "+" : ""}
      {value.toFixed(2)}%
    </Text>
  );
}

/** Segmented control (port of web Segmented) for card-local switches:
 * chart windows, asset switch, holdings sort, wallet subtabs. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  stretch = false,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** Equal-width columns filling the parent width (web parity for
   * standalone switches); default hugs content (header-row usage). */
  stretch?: boolean;
}) {
  const { palette } = useShell();
  const reduceMotion = useReduceMotion();
  // Sliding active pill: option layouts are measured onLayout; the pill
  // (absolute, behind the options) animates x/width to the active one.
  // First placement is instant; later moves animate (unless reduced).
  const layouts = useRef(new Map<string, PillLayout>());
  const lastTarget = useRef<PillLayout | null>(null);
  const pillX = useRef(new Animated.Value(0)).current;
  const pillW = useRef(new Animated.Value(0)).current;
  const pillOpacity = useRef(new Animated.Value(0)).current;
  const pillReady = useRef(false);
  const pillAnim = useRef<Animated.CompositeAnimation | null>(null);
  const animating = useRef(false);
  const prevValue = useRef(value);

  const syncPill = useCallback(
    (animate: boolean) => {
      const target = segmentedPillTarget(layouts.current, value);
      if (!target) return;
      lastTarget.current = target;
      pillAnim.current?.stop();
      if (!pillReady.current || !animate || reduceMotion) {
        pillX.setValue(target.x);
        pillW.setValue(target.width);
        pillOpacity.setValue(1);
        pillReady.current = true;
        animating.current = false;
        return;
      }
      animating.current = true;
      pillAnim.current = Animated.parallel([
        Animated.timing(pillX, {
          toValue: target.x,
          duration: MOTION.base,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: false,
        }),
        Animated.timing(pillW, {
          toValue: target.width,
          duration: MOTION.base,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: false,
        }),
      ]);
      pillAnim.current.start(({ finished }) => {
        if (finished) animating.current = false;
      });
    },
    [pillOpacity, pillW, pillX, reduceMotion, value],
  );

  useEffect(() => {
    syncPill(true);
    prevValue.current = value;
  }, [syncPill, value]);

  const onOptionLayout = (optionValue: T) => (e: LayoutChangeEvent) => {
    const { x, width } = e.nativeEvent.layout;
    layouts.current.set(optionValue, { x, width });
    // First measurement of the active option lands after the mount
    // effect on some platforms (web) — place the pill now, instantly.
    if (optionValue === value && !pillReady.current) syncPill(false);
    // Resize/rotation while idle: re-place instantly (no slide). The
    // prevValue guard keeps a just-changed selection on the animated
    // path (effect below) instead of jumping here during layout.
    if (optionValue === value && prevValue.current === value && pillReady.current && !animating.current) {
      const last = lastTarget.current;
      if (!last || last.x !== x || last.width !== width) syncPill(false);
    }
  };

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{
        alignSelf: stretch ? "stretch" : "flex-start",
        maxWidth: "100%",
        backgroundColor: palette.surface2,
        borderRadius: 999,
        padding: 3,
      }}
    >
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: 3,
          bottom: 3,
          left: 0,
          width: pillW,
          borderRadius: 999,
          backgroundColor: palette.brand,
          opacity: pillOpacity,
          transform: [{ translateX: pillX }],
        }}
      />
      <View style={{ flexDirection: "row", gap: 2 }}>
        {options.map((o) => {
          const active = o.value === value;
          return (
            <Pressable
              key={o.value}
              accessibilityRole="tab"
              accessibilityLabel={o.label}
              accessibilityState={{ selected: active }}
              onPress={() => onChange(o.value)}
              onLayout={onOptionLayout(o.value)}
              style={({ pressed }) => ({
                // Equal columns only when the track is stretched to a
                // definite width; in hug mode flex:1 (basis 0) squeezes
                // labels ("30D" -> "3…") — natural widths there.
                ...(stretch ? { flex: 1 } : null),
                borderRadius: 999,
                paddingHorizontal: stretch ? 8 : 12,
                paddingVertical: 5,
                alignItems: "center",
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.3}
                style={{
                  color: active ? palette.brandInk : palette.text,
                  fontFamily: "Inter",
                  fontWeight: active ? "800" : "600",
                  fontSize: 12,
                  // Last-glyph clip guard (see primaryBtnText).
                  paddingRight: 3,
                }}
              >
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
