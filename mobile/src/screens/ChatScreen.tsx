import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { friendlyErrorMessage } from "@stridebot/contract/api";
import type { ChatBlock, ChatStreamEvent } from "@stridebot/contract/chat";
import { chatBubbleColors } from "@stridebot/contract/theme";
import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  AppState,
  Easing,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type ScrollViewInstance,
  useWindowDimensions,
  View,
} from "react-native";

import type { InboxMessage, InboxPullResponse, InboxResponse } from "@stridebot/contract/types";
import { api } from "../api";
import { sessionManager } from "../session";
import { hapticError, hapticTap } from "../haptics";
import { inboxKindIcon, scheduledStripState } from "../inbox";
import { percentTone, streamingMarkdownText, timeAgo } from "../format";
import {
  COMPOSER_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  composerHeightFromContent,
  keyboardHeightFromEvent,
  stickAfterScroll,
} from "../keyboard";
import { createDeltaBatcher, sendChatMessage } from "../chatStream";
import { loadChatCache, scheduleChatCacheSave } from "../chatCache";
import { dayLabel, daySeparatorLabel, firstUnseenIndex, formatMessageTime, maxMessageTs, parseMessageTs } from "../chatDates";
import { loadUiState, saveUiState } from "../storage";
import { MOTION } from "../motion";
import { useReduceMotion } from "../useReduceMotion";
import {
  COMMAND_SUGGESTIONS,
  filterCommands,
  pickCommandCompletion,
  type CommandSuggestion,
} from "../commands";
import { InlineText } from "../InlineText";
import {
  isTableSeparatorLine,
  pipeRowCells,
  TABLE_COLUMN_GAP,
  TABLE_ROW_PADDING_X,
  tableColumnWidths,
} from "../inlineMarkdown";
import { BrandMark, ErrorBox, FadeIn, LoadingView, useStyles } from "../components";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useShell } from "../store";

interface UiMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  blocks: ChatBlock[];
  streaming?: boolean;
  /** Epoch ms when the message was sent/answered (server created_at for
   * history rows, local clock for optimistic/pull appends). */
  ts?: number;
  /** Scheduled delivery pulled into chat (icon + entrance treatment). */
  scheduled?: boolean;
  /** Play the entrance animation on mount (live pull only; stripped
   * by the snapshot cache and history reloads so it never replays). */
  enterAnim?: boolean;
}

let nextId = 1;
const uid = () => `m${nextId++}`;

/** Stable identity for server history rows (base key; callers append
 * an occurrence suffix for exact duplicates). Fresh loads used to
 * mint uid() per row, so the cache→fresh data swap changed every
 * FlatList key and reset the scroll offset to the top (device
 * report: app opens at the oldest loaded message). Same row →
 * same key across loads and cache restores. */
function historyMessageIdBase(role: string, text: string, ts: number | undefined): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return `h:${role}:${ts ?? "na"}:${h.toString(36)}`;
}

/** Chat geometry shared by the FlatList padding, the bubble
 * padding, and BlockView's table available-width estimate —
 * change here, all three sites follow. */
const CHAT_LIST_PADDING_X = 10;
const BUBBLE_PADDING_X = 12;

/**
 * Softens the streaming→final swap (streamed pipe-text replaced by
 * server blocks at `done`): on the streaming→settled transition the
 * bubble dips to 45% opacity and eases back, masking the layout
 * jump. Mounting while already settled never animates (no replay
 * on list recycling); reduced motion skips it entirely.
 */
function FinalizeFade({ streaming, children }: { streaming: boolean; children: React.ReactNode }) {
  const reduced = useReduceMotion();
  const opacity = useRef(new Animated.Value(1)).current;
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (streaming) {
      wasStreaming.current = true;
      opacity.setValue(1);
      return;
    }
    if (wasStreaming.current) {
      wasStreaming.current = false;
      if (!reduced) {
        opacity.setValue(0.45);
        Animated.timing(opacity, {
          toValue: 1,
          duration: MOTION.base,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();
      }
    }
  }, [streaming, reduced, opacity]);
  return <Animated.View style={{ opacity, width: "100%" }}>{children}</Animated.View>;
}

/** Animated three-dot typing indicator (streaming placeholder). */
function TypingDots({ color }: { color: string }) {
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setPhase((p) => (p + 1) % 3), 350);
    return () => clearInterval(t);
  }, []);
  return (
    <View style={{ flexDirection: "row", gap: 5, paddingVertical: 6 }} accessibilityLabel="StrideBot is typing">
      {[0, 1, 2].map((i) => (
        <View
          key={i}
          style={{
            width: 7,
            height: 7,
            borderRadius: 999,
            backgroundColor: color,
            opacity: phase === i ? 1 : 0.3,
          }}
        />
      ))}
    </View>
  );
}

function asBlocks(raw: unknown): ChatBlock[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (b): b is ChatBlock =>
      !!b &&
      typeof b === "object" &&
      "type" in b &&
      // "buttons" blocks are legacy-only (quick actions removed
      // 2026-12-12): filtered out so stored history renders clean.
      ["text", "table", "code"].includes(String(b.type)),
  );
}

function BlockView({
  block,
  onAction,
}: {
  block: ChatBlock;
  onAction: (button: { label: string; action: unknown }) => void;
}) {
  const styles = useStyles();
  const { palette } = useShell();
  const { width: windowWidth } = useWindowDimensions();
  // Assistant bubble content width (bubble max 100%): window minus
  // list padding and bubble padding on both sides. Tables wider
  // than this scroll sideways (Telegram-style).
  const bubbleContentWidth = Math.max(
    180,
    windowWidth - CHAT_LIST_PADDING_X * 2 - BUBBLE_PADDING_X * 2,
  );
  // FlatList recycles cells: a sideways-scrolled table's offset
  // would leak into the next message reusing this cell. Reset to
  // the first column whenever the rendered block object changes
  // (settled blocks are identity-stable across re-renders).
  const tableScrollRef = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    tableScrollRef.current?.scrollTo({ x: 0, animated: false });
  }, [block]);
  if (block.type === "text")
    return <InlineText text={block.text} style={[styles.body, { color: palette.text }]} />;
  if (block.type === "code") {
    // Models fence wide tables as code; pipe-rows inside a fence
    // render as a divided table (device report: pipe soup with no
    // line dividers) when a block has >= pipe rows. Shell pipes in
    // real code (a single `cmd | cmd` line) stay monospace.
    const rawLines = block.text.split("\n");
    const pipeIdx = rawLines
      .map((l, i) => (pipeRowCells(l) && !isTableSeparatorLine(l) ? i : -1))
      .filter((i) => i >= 0);
    const promotePipes = pipeIdx.length >= 2;
    const sepIdx = rawLines.findIndex((l) => isTableSeparatorLine(l));
    const firstPipeIdx = pipeIdx.length > 0 ? pipeIdx[0] : -1;
    const lastPipeIdx = pipeIdx.length > 0 ? pipeIdx[pipeIdx.length - 1] : -1;
    // Code container padding (10px sides + hairline border) comes
    // off the bubble width before sizing the table.
    const avail = bubbleContentWidth - 22;
    const pipeWidths = promotePipes
      ? tableColumnWidths(
          pipeIdx.map((i) => pipeRowCells(rawLines[i]) ?? []),
          avail,
        )
      : [];
    const pipeTotal =
      pipeWidths.reduce((a, b) => a + b, 0) +
      TABLE_ROW_PADDING_X * 2 +
      TABLE_COLUMN_GAP * Math.max(0, pipeWidths.length - 1);
    const monoLine = (line: string, key: number) => (
      <Text
        key={key}
        selectable
        style={{ color: palette.text, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 13, paddingVertical: 2 }}
      >
        {line}
      </Text>
    );
    return (
      <View
        style={{
          backgroundColor: palette.surface,
          borderRadius: 12,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: `${palette.hint}55`,
          padding: 10,
        }}
      >
        {promotePipes ? (
          <>
            {rawLines.slice(0, firstPipeIdx).map((line, i) => (line.trim() === "" ? null : monoLine(line, i)))}
            <ScrollView
              ref={tableScrollRef}
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              accessibilityLabel={
                pipeTotal > avail ? "Table, swipe sideways to see all columns" : undefined
              }
            >
              <View style={{ width: pipeTotal }}>
                {rawLines.slice(firstPipeIdx, lastPipeIdx + 1).map((line, i) => {
                  const idx = firstPipeIdx + i;
                  if (isTableSeparatorLine(line)) return null;
                  const cells = pipeRowCells(line);
                  if (cells) {
                    const isHeader = sepIdx > 0 && idx < sepIdx;
                    const rowOrdinal = pipeIdx.indexOf(idx);
                    return (
                      <View
                        key={idx}
                        style={{
                          flexDirection: "row",
                          paddingHorizontal: TABLE_ROW_PADDING_X,
                          paddingVertical: 6,
                          backgroundColor: !isHeader && rowOrdinal % 2 === 1 ? `${palette.hint}14` : "transparent",
                          borderBottomWidth: idx === lastPipeIdx ? 0 : StyleSheet.hairlineWidth,
                          borderBottomColor: `${palette.hint}4d`,
                        }}
                      >
                        {cells.map((c, ci) => (
                          <InlineText
                            key={ci}
                            text={c}
                            style={[
                              styles.body,
                              { width: pipeWidths[ci] ?? 80, fontSize: 13.5, lineHeight: 18 },
                              isHeader ? { fontWeight: "800" as const } : null,
                              ci < cells.length - 1
                                ? {
                                    paddingRight: TABLE_COLUMN_GAP,
                                    borderRightWidth: StyleSheet.hairlineWidth,
                                    borderRightColor: `${palette.hint}4d`,
                                  }
                                : null,
                            ]}
                          />
                        ))}
                      </View>
                    );
                  }
                  if (line.trim() === "") return null;
                  return (
                    <Text
                      key={idx}
                      selectable
                      style={{
                        color: palette.text,
                        fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
                        fontSize: 13,
                        paddingVertical: 2,
                        width: pipeTotal,
                      }}
                    >
                      {line}
                    </Text>
                  );
                })}
              </View>
            </ScrollView>
            {rawLines.slice(lastPipeIdx + 1).map((line, i) => (line.trim() === "" ? null : monoLine(line, 10000 + i)))}
          </>
        ) : (
          rawLines.map((line, i) =>
            line.trim() === "" ? <View key={i} style={{ height: 6 }} /> : monoLine(line, i),
          )
        )}
      </View>
    );
  }
  if (block.type === "table") {
    const cols = block.headers?.length ?? block.rows[0]?.length ?? 0;
    const visibleRows = block.rows.slice(0, 30);
    // Telegram-style swipeable table (device report): columns keep
    // natural widths and the whole table scrolls sideways when it
    // is wider than the bubble, instead of squeezing every column
    // to fit (which crushed prose columns unreadably). Narrow
    // tables still fill the bubble exactly. Hairline row dividers
    // in both themes.
    const widths = tableColumnWidths(
      block.headers ? [block.headers, ...block.rows] : block.rows,
      bubbleContentWidth,
    );
    const total =
      widths.reduce((a, b) => a + b, 0) +
      TABLE_ROW_PADDING_X * 2 +
      TABLE_COLUMN_GAP * Math.max(0, widths.length - 1);
    return (
      <View>
        <ScrollView
          ref={tableScrollRef}
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          accessibilityLabel={
            total > bubbleContentWidth ? "Table, swipe sideways to see all columns" : undefined
          }
        >
          <View style={{ width: total }}>
            {block.headers ? (
              <View
                style={{
                  flexDirection: "row",
                  backgroundColor: palette.surface,
                  borderRadius: 8,
                  paddingHorizontal: TABLE_ROW_PADDING_X,
                  paddingVertical: 6,
                  marginBottom: 4,
                }}
              >
                {block.headers.map((h, i) => (
                  <InlineText
                    key={i}
                    text={h}
                    style={[
                      styles.body,
                      { width: widths[i] ?? 80, fontWeight: "800", fontSize: 13.5, lineHeight: 18 },
                      i < (block.headers?.length ?? 0) - 1
                        ? {
                            paddingRight: TABLE_COLUMN_GAP,
                            borderRightWidth: StyleSheet.hairlineWidth,
                            borderRightColor: `${palette.hint}4d`,
                          }
                        : null,
                    ]}
                  />
                ))}
              </View>
            ) : null}
            {visibleRows.map((row, r) => (
              <View
                key={r}
                style={{
                  flexDirection: "row",
                  paddingHorizontal: TABLE_ROW_PADDING_X,
                  paddingVertical: 6,
                  backgroundColor: r % 2 === 1 ? `${palette.hint}14` : "transparent",
                  borderBottomWidth: r < visibleRows.length - 1 ? StyleSheet.hairlineWidth : 0,
                  borderBottomColor: `${palette.hint}4d`,
                }}
              >
                {Array.from({ length: cols }).map((_, c) => {
                  const tone = percentTone(row[c] ?? "");
                  return (
                    <InlineText
                      key={c}
                      text={row[c] ?? ""}
                      style={[
                        styles.body,
                        { width: widths[c] ?? 80, fontSize: 13.5, lineHeight: 18 },
                        tone === "gain"
                          ? { color: palette.gain, fontWeight: "700" as const }
                          : tone === "loss"
                            ? { color: palette.loss, fontWeight: "700" as const }
                            : null,
                        c < cols - 1
                          ? {
                              paddingRight: TABLE_COLUMN_GAP,
                              borderRightWidth: StyleSheet.hairlineWidth,
                              borderRightColor: `${palette.hint}4d`,
                            }
                          : null,
                      ]}
                    />
                  );
                })}
              </View>
            ))}
          </View>
        </ScrollView>
        {block.rows.length > 30 ? <Text style={styles.hint}>… {block.rows.length - 30} more rows</Text> : null}
      </View>
    );
  }
  // buttons
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {block.buttons.map((b, i) => (
        <Pressable
          key={i}
          onPress={() => onAction(b)}
          style={{
            borderWidth: 1,
            borderColor: palette.brandOnTint,
            backgroundColor: palette.bg,
            borderRadius: 999,
            paddingHorizontal: 12,
            paddingVertical: 7,
          }}
        >
          <Text style={{ color: palette.brandOnTint, fontWeight: "700", fontSize: 13 }}>{b.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * One chat row, memoized: streaming flushes patch only the
 * streaming message object, so untouched rows bail out by props
 * instead of re-rendering their whole subtree at ~30fps.
 * `copied` is a boolean prop (not the parent's copiedId) so one
 * copy action doesn't invalidate every row.
 */
/** Entrance animation values for live-pulled scheduled messages,
 * keyed by message id at module level so they survive FlatList
 * cell recycling (the render window shifts when the keyboard
 * resizes the viewport, remounting rows mid-entrance). A remounted
 * cell reattaches the same values and resumes instead of snapping
 * to settled or replaying from invisible — both read as flicker. */
const scheduledEnterAnims = new Map<string, { progress: Animated.Value; pulse: Animated.Value }>();

/** Shared settled values for ordinary (non-entrance) rows. */
const settledEnterAnim = { progress: new Animated.Value(1), pulse: new Animated.Value(0) };

/** Current value of an Animated.Value (exists at runtime; missing
 * from the public TS types). Used to resume entrance animations
 * proportionally after a cell remount. */
function animatedValueNow(value: Animated.Value): number {
  return (value as unknown as { __getValue(): number }).__getValue();
}

function scheduledEnterAnim(id: string): { progress: Animated.Value; pulse: Animated.Value } {
  let anims = scheduledEnterAnims.get(id);
  if (!anims) {
    anims = { progress: new Animated.Value(0), pulse: new Animated.Value(1) };
    scheduledEnterAnims.set(id, anims);
    if (scheduledEnterAnims.size > 100) {
      const oldest = scheduledEnterAnims.keys().next().value;
      if (oldest !== undefined && oldest !== id) scheduledEnterAnims.delete(oldest);
    }
  }
  return anims;
}

const ChatRow = memo(function ChatRow({
  item,
  copied,
  onCopy,
  onAction,
  reduceMotion,
  dayLabelText,
  showNewDivider,
}: {
  item: UiMessage;
  copied: boolean;
  onCopy: (item: UiMessage) => void;
  onAction: (button: { label: string; action: unknown }) => void;
  reduceMotion: boolean;
  /** Day-separator label when this message starts a new local day. */
  dayLabelText: string | null;
  /** True for the first message past the last-seen watermark. */
  showNewDivider: boolean;
}) {
  const { palette } = useShell();
  const bubbles = chatBubbleColors(palette);
  const isUser = item.role === "user";
  const isAssistant = item.role === "assistant";
  // Entrance for live-pulled scheduled messages: rise+fade with a
  // brand border pulse that decays. Starts settled (1 / no border)
  // for every other row and on recycling to an already-seen id.
  const { progress: enterProgress, pulse: enterPulse } =
    item.enterAnim && !reduceMotion ? scheduledEnterAnim(item.id) : settledEnterAnim;
  useEffect(() => {
    if (!item.enterAnim || reduceMotion) {
      // Settled state for ordinary rows. Entrance rows resume from
      // their current (possibly mid-flight) values below — timing
      // animates from the current value, so a recycled cell picks
      // the entrance up where it left off instead of snapping.
      enterProgress.setValue(1);
      enterPulse.setValue(0);
      return;
    }
    // Resume proportionally: a remount mid-entrance continues from
    // the current values over the REMAINING duration, instead of
    // restarting the full rise/pulse (which extended the border
    // glow on every recycle).
    const animations: Animated.CompositeAnimation[] = [];
    const progressNow = animatedValueNow(enterProgress);
    if (progressNow < 1) {
      animations.push(
        Animated.timing(enterProgress, {
          toValue: 1,
          duration: Math.max(1, Math.round(MOTION.base * (1 - progressNow))),
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      );
    }
    const pulseNow = animatedValueNow(enterPulse);
    if (pulseNow > 0) {
      animations.push(
        Animated.timing(enterPulse, {
          toValue: 0,
          duration: Math.max(1, Math.round(1400 * pulseNow)),
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      );
    }
    animations.forEach((a) => a.start());
    return () => {
      animations.forEach((a) => a.stop());
    };
  }, [item.id, item.enterAnim, reduceMotion, enterProgress, enterPulse]);
  const enterBorderColor = enterPulse.interpolate({
    inputRange: [0, 1],
    outputRange: ["rgba(0, 0, 0, 0)", palette.brand],
  });
  return (
    <View style={{ alignItems: isUser ? "flex-end" : "flex-start" }}>
      {dayLabelText ? (
        <View style={{ alignSelf: "stretch", alignItems: "center", marginBottom: 2 }}>
          <View
            style={{ backgroundColor: palette.surface2, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 }}
          >
            <Text style={{ color: palette.hint, fontSize: 12, fontWeight: "600" }}>{dayLabelText}</Text>
          </View>
        </View>
      ) : null}
      {showNewDivider ? (
        <View style={{ alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 2 }}>
          <View style={{ flex: 1, height: 1, backgroundColor: palette.brand, opacity: 0.45 }} />
          <Text style={{ color: palette.brand, fontSize: 12, fontWeight: "800" }}>New</Text>
          <View style={{ flex: 1, height: 1, backgroundColor: palette.brand, opacity: 0.45 }} />
        </View>
      ) : null}
      <Animated.View
        style={{
          flexDirection: "row",
          alignItems: "flex-end",
          maxWidth: "100%",
          opacity: enterProgress,
          transform: [{ translateY: enterProgress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
        }}
      >
        <Animated.View
          style={{
            flexShrink: 1,
            // No avatar gutter anymore (device feedback): the
            // assistant card runs almost full-screen like Telegram
            // bot bubbles, giving tables/content maximum width.
            maxWidth: isAssistant ? "100%" : "88%",
            backgroundColor: isUser
              ? bubbles.outgoingBg
              : item.role === "error"
                ? palette.surface
                : bubbles.incomingBg,
            borderRadius: 16,
            borderBottomLeftRadius: isUser ? 16 : 4,
            borderBottomRightRadius: isUser ? 4 : 16,
            paddingHorizontal: BUBBLE_PADDING_X,
            paddingVertical: 10,
            gap: 8,
            borderWidth: item.enterAnim ? 1.5 : 0,
            borderColor: enterBorderColor,
            ...(item.role === "error" ? { borderLeftWidth: 4, borderLeftColor: palette.loss } : {}),
          }}
        >
          {item.scheduled ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Ionicons name="time-outline" size={14} color={palette.brandOnTint} />
              <Text style={{ color: palette.brandOnTint, fontSize: 11, fontWeight: "700" }}>Scheduled update</Text>
            </View>
          ) : null}
          <FinalizeFade streaming={!!item.streaming}>
          {item.blocks.length > 0 ? (
            item.blocks.map((b, i) => <BlockView key={i} block={b} onAction={onAction} />)
          ) : isUser ? (
            <Text style={{ color: bubbles.outgoingText, fontFamily: "Inter", fontSize: 15, lineHeight: 22 }}>
              {item.text || (item.streaming ? "…" : "")}
            </Text>
          ) : item.streaming && !item.text ? (
            <TypingDots color={bubbles.incomingText} />
          ) : (
            // Assistant plain/streaming text gets the same inline
            // markdown rendering as finished text blocks; user
            // text stays literal (their asterisks are theirs).
            // Streaming text is the RAW model stream (HTML tags,
            // entities) — convert to display markdown per delta
            // so it doesn't read unformatted until `done` swaps
            // in the server-parsed blocks.
            <InlineText
              text={item.streaming ? streamingMarkdownText(item.text) : item.text}
              style={{ color: bubbles.incomingText, fontFamily: "Inter", fontSize: 15, lineHeight: 22 }}
              streaming={!!item.streaming && !reduceMotion}
            />
          )}
          </FinalizeFade>
          {!item.streaming && item.ts != null ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", marginTop: 2 }}>
              <Text style={{ color: isUser ? bubbles.outgoingText : palette.hint, opacity: 0.8, fontSize: 11 }}>
                {formatMessageTime(item.ts)}
              </Text>
            </View>
          ) : null}
        </Animated.View>
      </Animated.View>
      {isAssistant && !item.streaming && item.text ? (
        <View style={{ flexDirection: "row", marginLeft: 2, marginTop: 2 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copied ? "Copied" : "Copy message"}
            hitSlop={8}
            onPress={() => void onCopy(item)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 6,
              paddingVertical: 4,
              borderRadius: 999,
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Ionicons
              name={copied ? "checkmark" : "copy-outline"}
              size={13}
              color={copied ? palette.gain : palette.hint}
            />
            <Text
              style={{
                color: copied ? palette.gain : palette.hint,
                fontSize: 12,
                fontWeight: "600",
              }}
            >
              {copied ? "Copied" : "Copy"}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

export function ChatScreen() {
  const styles = useStyles();
  const { palette, chatDraft, setChatDraft, chatPrefill, setChatPrefill, setMode, setAppScreen, inboxUnread, refreshInboxUnread } =
    useShell();
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [limit, setLimit] = useState(50);
  const listRef = useRef<FlatList<UiMessage>>(null);
  // Stick-to-bottom: follow the stream while stuck; a deliberate scroll
  // up unsticks (see nextStickState for the keyboard-aware hysteresis).
  const stickRef = useRef(true);
  // Turn-in-flight mirror for the scroll handler: while a turn is
  // sending (plus a settle grace window after done), content-growth
  // distance spikes must not unstick — only genuine upward user
  // scrolls do (see onScroll). Turn token guards the grace timeout
  // from clobbering a subsequent turn's flag.
  const sendingRef = useRef(false);
  const turnTokenRef = useRef(0);
  const reduceMotion = useReduceMotion();
  const { width: windowWidth } = useWindowDimensions();
  // Drawer-push panel width (OpenCode/ChatGPT pattern): ~80% of the
  // screen, capped — the chat content shifts right by this much so
  // the composer is pushed, never covered.
  const panelWidth = Math.min(340, windowWidth * 0.8);
  // Follow-scroll cadence while streaming (animated, throttled —
  // per-delta instant jumps read as stepping on device).
  // Direction-aware stick tracking: programmatic follow-scrolls
  // only ever move DOWN; an upward offset jump is the user reading
  // history. (Distance-only hysteresis unstuck itself mid-stream:
  // growth spiked distance-to-bottom between follow ticks.)
  const lastOffsetRef = useRef(0);
  // After send we anchor the viewport on the user's message; for
  // ~1s the anchor wins over both unstick detection and follow
  // scrolls so the reply starts streaming in view under it.
  const anchorUntilRef = useRef(0);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  // Initial scroll position: open at the NEWEST message. The list
  // mounts with data (cache/fetch), but virtualized scrollToEnd
  // estimates landed at the oldest message (device report) —
  // initialScrollIndex at mount plus a scrollToIndex once data
  // first appears covers both mount timings. This must re-run
  // after the cache→fresh data swap too (the swap reset the
  // offset to the top on device despite the first scroll having
  // landed): pending stays set until the user actually drags
  // (onScrollBeginDrag), and each distinct list length gets one
  // attempt. The load completion below also re-asserts directly
  // for the same-length swap case this effect can't observe.
  const initialScrollPendingRef = useRef(false);
  const userScrolledRef = useRef(false);
  const initialScrollAttemptedForRef = useRef(-1);
  // Until initial bottom positioning has actually landed, the list
  // stays invisible: virtualized initial scrolls against
  // unmeasured cells land mid-list/top via estimates and then
  // visibly jump as measurement converges (device recordings:
  // opens at oldest messages, then jumps to newest ~1-2s later).
  // Positioning completes on reaching the bottom, on user drag,
  // or on a fallback timer so failed convergence never blanks
  // the chat permanently.
  const [initialPositioned, setInitialPositioned] = useState(false);
  const initialPositionedRef = useRef(false);
  const initialFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewportHeightRef = useRef(0);
  const markInitialPositioned = useCallback(() => {
    if (!initialPositionedRef.current) {
      initialPositionedRef.current = true;
      setInitialPositioned(true);
    }
  }, []);
  // (Re)arm the reveal fallback: fresh data landing restarts the
  // window so a slow cache→fresh swap can't reveal the list
  // mid-convergence at the first attempt's deadline.
  const armInitialFallback = useCallback(() => {
    if (initialPositionedRef.current) return;
    if (initialFallbackTimerRef.current) clearTimeout(initialFallbackTimerRef.current);
    initialFallbackTimerRef.current = setTimeout(markInitialPositioned, 1800);
  }, [markInitialPositioned]);
  useEffect(() => {
    if (loading || messages.length === 0 || userScrolledRef.current) return;
    if (initialScrollAttemptedForRef.current === messages.length) return;
    initialScrollAttemptedForRef.current = messages.length;
    initialScrollPendingRef.current = true;
    armInitialFallback();
    const raf = requestAnimationFrame(() => {
      try {
        listRef.current?.scrollToIndex({
          index: messagesRef.current.length - 1,
          viewPosition: 1,
          animated: false,
        });
      } catch {
        listRef.current?.scrollToEnd({ animated: false });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [loading, messages.length, markInitialPositioned, armInitialFallback]);

  // Snapshot settled messages for instant restore after remounts
  // (lock cycles) and process death; the fresh fetch reconciles.
  useEffect(() => {
    scheduleChatCacheSave(
      messages
        .filter((m) => !m.streaming)
        .map((m) => ({ id: m.id, role: m.role, text: m.text, blocks: m.blocks, ts: m.ts, scheduled: m.scheduled })),
    );
  }, [messages]);

  // Unseen tracking: messages newer than the persisted last-seen
  // watermark render a "New" divider + per-message New pills.
  // The watermark advances only when the thread bottom is reached
  // (or the app backgrounds), so opening the app to the top of a
  // long history does not silently clear deliveries unseen below.
  const [unseenSince, setUnseenSince] = useState(0);
  const lastSeenRef = useRef(0);
  const unseenLoadedRef = useRef(false);
  // (Per-message "New" pills were removed; only the divider above
  // the first unseen message marks the unread region.)
  // Scheduled-delivery identity survives history reloads (server
  // rows carry no marker): keys of "role:text" for pulled/cached
  // scheduled messages, reapplied in loadHistory.
  const scheduledKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    void loadUiState().then((s) => {
      if (!alive) return;
      const v = typeof s.lastSeenChatTs === "number" && s.lastSeenChatTs > 0 ? s.lastSeenChatTs : 0;
      unseenLoadedRef.current = true;
      lastSeenRef.current = Math.max(lastSeenRef.current, v);
      setUnseenSince(v);
    });
    return () => {
      alive = false;
    };
  }, []);
  // Deliberately NOT persisted on background/unmount: "seen" means
  // the bottom was actually reached this session. Killing the app
  // mid-history reshows the divider next open (safe direction).
  const persistLastSeen = useCallback(() => {
    if (!unseenLoadedRef.current) return;
    const max = maxMessageTs(messagesRef.current);
    if (max > lastSeenRef.current) {
      lastSeenRef.current = max;
      void saveUiState({ lastSeenChatTs: max });
    }
  }, []);

  // Scrolling date pill: follows the first visible message's day
  // while the user scrolls, fades out shortly after scrolling stops.
  const [stickyDay, setStickyDay] = useState<string | null>(null);
  const [stickyVisible, setStickyVisible] = useState(false);
  // Scroll-to-latest pill: shown while reading history away from
  // the bottom (hysteresis in onScroll), tap returns to newest.
  const [showScrollDown, setShowScrollDown] = useState(false);
  const stickyHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleStickyHide = useCallback(() => {
    if (stickyHideTimerRef.current) clearTimeout(stickyHideTimerRef.current);
    stickyHideTimerRef.current = setTimeout(() => setStickyVisible(false), 1200);
  }, []);
  useEffect(() => {
    return () => {
      if (stickyHideTimerRef.current) clearTimeout(stickyHideTimerRef.current);
    };
  }, []);
  const handleViewableItemsChanged = useCallback(
    ({
      viewableItems,
    }: {
      viewableItems: readonly { index: number | null | undefined; item: UiMessage; isViewable: boolean }[];
    }) => {
      const first = viewableItems
        .filter((v) => v.isViewable && v.index != null)
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))[0];
      const ts = first?.item?.ts;
      if (ts != null) {
        const label = dayLabel(ts);
        setStickyDay((prev) => (prev === label ? prev : label));
      }
    },
    [],
  );
  const viewabilityConfigCallbackPairs = useRef([
    { viewabilityConfig: { itemVisiblePercentThreshold: 40 }, onViewableItemsChanged: handleViewableItemsChanged },
  ]).current;
  // Manual keyboard tracking instead of KeyboardAvoidingView: in this
  // shell layout KAV's padding didn't engage on device (keyboard
  // covered the input). Listening to frame changes is deterministic.
  // The padding is an Animated.Value, NOT state: keyboard frame
  // events fire per animation frame, and setState there re-rendered
  // the whole chat (rich blocks included) dozens of times per
  // keyboard slide — visible as content flicker/jitter on device
  // (recorded). Frame events now only drive the animated padding
  // and a ref the scroll logic reads; the scrollToEnd correction
  // runs on keyboardDidShow (re-asserted after the IME settles).
  // The list uses keyboardDismissMode="none" for the same reason:
  // programmatic stick scrolls must never dismiss the keyboard
  // the user just opened (device report: repeated re-triggering,
  // last message left below the fold behind the composer).
  const kbPadAnim = useRef(new Animated.Value(0)).current;
  const kbHeightRef = useRef(0);
  const [kbShown, setKbShown] = useState(false);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    const applyFrame = (e: { endCoordinates?: { height?: number } }) => {
      const h = keyboardHeightFromEvent(e);
      kbHeightRef.current = h;
      kbPadAnim.setValue(h);
    };
    const show = (e: { endCoordinates?: { height?: number } }) => {
      // Capture stick-to-bottom BEFORE the viewport shrinks (after the
      // padding lands, onScroll would read the user as scrolled-up and
      // suppress the scroll, leaving the last message under the
      // keyboard — observed on device).
      const stick = stickRef.current;
      setKbShown(true);
      applyFrame(e);
      if (stick) {
        // Re-assert after the IME animation settles too: the first
        // correction lands mid-resize, where maintainVisibleContent-
        // Position anchoring can undo it and leave the last message
        // below the fold behind the composer (device report). The
        // captured stick decides whether to fire at all, but each
        // re-checks the live ref at execution: a deliberate drag
        // upward inside the window unsticks and must not be yanked
        // back to the bottom.
        setTimeout(() => {
          if (stickRef.current) listRef.current?.scrollToEnd({ animated: false });
        }, 80);
        setTimeout(() => {
          if (stickRef.current) listRef.current?.scrollToEnd({ animated: false });
        }, 350);
      }
    };
    const hide = () => {
      kbHeightRef.current = 0;
      kbPadAnim.setValue(0);
      setKbShown(false);
    };
    const subs = [
      Keyboard.addListener("keyboardDidShow", show),
      Keyboard.addListener("keyboardDidChangeFrame", applyFrame),
      Keyboard.addListener("keyboardDidHide", hide),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [kbPadAnim]);

  const loadHistory = useCallback(
    async (lim: number) => {
      const res = await api<{
        ok: boolean;
        messages: { role: string; text: string; blocks: unknown; created_at?: string | null }[];
      }>(`/api/miniapp/chat/history?limit=${lim}`);
      const occurrences = new Map<string, number>();
      return (res.messages ?? []).map((m) => {
        const role = (m.role === "user" ? "user" : "assistant") as UiMessage["role"];
        const ts = parseMessageTs(m.created_at) ?? undefined;
        const base = historyMessageIdBase(role, m.text, ts);
        const occurrence = occurrences.get(base) ?? 0;
        occurrences.set(base, occurrence + 1);
        return {
          id: `${base}:${occurrence}`,
          role,
          text: m.text,
          blocks: asBlocks(m.blocks),
          ts,
          scheduled: scheduledKeysRef.current.has(`${role}:${m.text}`) || undefined,
        };
      });
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    // Instant restore: render the snapshot (memory layer first,
    // then disk) instead of a spinner while history refetches.
    void loadChatCache().then((cached) => {
      if (!alive || !cached || cached.length === 0 || turnTokenRef.current > 0) return;
      for (const m of cached) {
        if (m.scheduled) scheduledKeysRef.current.add(`${m.role}:${m.text}`);
      }
      // Remap to the same deterministic ids the fresh history load
      // will mint, so the swap doesn't churn every FlatList key
      // (scroll reset). Legacy rows without timestamps keep their
      // stored ids — the load-completion re-assert covers them.
      const occurrences = new Map<string, number>();
      setMessages(
        cached.map((m) => {
          if (m.ts == null) return m;
          const base = historyMessageIdBase(m.role, m.text, m.ts);
          const occurrence = occurrences.get(base) ?? 0;
          occurrences.set(base, occurrence + 1);
          return { ...m, id: `${base}:${occurrence}` };
        }),
      );
      setLoading(false);
    });
    loadHistory(50)
      .then((msgs) => {
        if (!alive) return;
        if (turnTokenRef.current === 0) {
          setMessages(msgs);
          // Re-assert the bottom after the cache→fresh swap (see
          // the initial-scroll effect): the swap can reset the
          // offset to the oldest loaded message even when the
          // length-gated effect can't observe a change. Skipped
          // once the user has dragged to read history.
          if (!userScrolledRef.current && msgs.length > 0) {
            initialScrollAttemptedForRef.current = -1;
            initialScrollPendingRef.current = true;
            armInitialFallback();
            requestAnimationFrame(() => {
              if (userScrolledRef.current) return;
              try {
                listRef.current?.scrollToIndex({ index: msgs.length - 1, viewPosition: 1, animated: false });
              } catch {
                listRef.current?.scrollToEnd({ animated: false });
              }
            });
          }
        } else {
          // A turn started while the fetch was in flight: keep the
          // live appends, add only strictly newer server rows.
          setMessages((prev) => {
            const maxPrev = maxMessageTs(prev);
            return [...prev, ...msgs.filter((m) => m.ts != null && m.ts > maxPrev)];
          });
        }
      })
      .catch((e: Error) => {
        // With cached messages on screen the offline banner already
        // communicates; only surface an error for an empty thread.
        if (alive && messagesRef.current.length === 0) setError(friendlyErrorMessage(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [loadHistory, armInitialFallback]);

  // Scheduled-delivery strip (OpenCode "Working" row pattern): the
  // strip is ALWAYS rendered (persistent schedule entry point —
  // device report). While a turn streams it shows the working
  // state; otherwise it previews the newest unread scheduled
  // delivery, or the idle logo-only compact pill.
  // Activating it pulls that delivery into the chat as a bot
  // message (one pending) or opens the side panel to pick one
  // (many / idle). Pending = unread inbox rows; the shell badge
  // refresh (60s poll / foreground) drives inboxUnread, which
  // retriggers the fetch here.
  const [pending, setPending] = useState<InboxMessage[]>([]);
  // Composer explicit height (see composerHeightFromContent): starts
  // at one line, follows content size up to the cap. Android is
  // exempt from pinning (below): its content-size event reports
  // the layout size, so a pinned height would ratchet up and never
  // shrink on backspace — Android auto-sizes natively instead.
  const [composerHeight, setComposerHeight] = useState(COMPOSER_MIN_HEIGHT);
  // Programmatic clears (send) don't guarantee a content-size
  // event on every platform: an emptied draft always resets to
  // one line.
  useEffect(() => {
    if (!chatDraft) setComposerHeight(COMPOSER_MIN_HEIGHT);
  }, [chatDraft]);
  const [pullingId, setPullingId] = useState<number | null>(null);
  // Last failed pull's item id (panel shows a retry hint on it;
  // cleared when a new pull starts).
  const [pullErrorId, setPullErrorId] = useState<number | null>(null);
  // Failure category for the panel retry hint (from the HTTP
  // status only — never raw error text): auth / conflict (already
  // in chat) / gone / network / server.
  const [pullErrorKind, setPullErrorKind] = useState<"auth" | "conflict" | "gone" | "network" | "server" | null>(null);
  const [panelMounted, setPanelMounted] = useState(false);
  const panelAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const pendingRefreshSeqRef = useRef(0);
  const refreshPending = useCallback(async () => {
    const seq = ++pendingRefreshSeqRef.current;
    try {
      const res = await api<InboxResponse>("/api/miniapp/inbox?limit=20&unread=1");
      // Ignore out-of-order responses (badge-effect fetch vs pull
      // finally fetch racing on a slow link): only the newest
      // request may replace the pending set, or the strip text
      // flip-flops between stale and fresh snapshots.
      if (pendingRefreshSeqRef.current === seq) {
        setPending(res.messages ?? []);
      }
    } catch {
      // Keep the last known pending set; the next badge refresh retries.
    }
  }, []);
  useEffect(() => {
    void refreshPending();
  }, [refreshPending, inboxUnread]);

  // Working-state logo pulse while a turn streams (static under
  // reduced motion).
  useEffect(() => {
    if (!sending || reduceMotion) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 0.35, duration: 450, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 450, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [sending, reduceMotion, pulseAnim]);

  const openPanel = useCallback(() => {
    // Always refetch: the strip is persistent now, so opening the
    // panel from the idle state must show server truth, not a
    // possibly stale pending list.
    void refreshPending();
    // The panel overlays the chat (outside the keyboard-padded
    // wrapper), so an open keyboard would cover its lower rows.
    Keyboard.dismiss();
    setPanelMounted(true);
    panelAnim.setValue(0);
    requestAnimationFrame(() => {
      Animated.timing(panelAnim, { toValue: 1, duration: reduceMotion ? 0 : 220, useNativeDriver: true }).start();
    });
  }, [panelAnim, reduceMotion, refreshPending]);

  const closePanel = useCallback(() => {
    if (reduceMotion) {
      setPanelMounted(false);
      return;
    }
    Animated.timing(panelAnim, { toValue: 0, duration: 180, useNativeDriver: true }).start(({ finished }) => {
      if (finished) setPanelMounted(false);
    });
  }, [panelAnim, reduceMotion]);

  const pullMessage = useCallback(
    async (msg: InboxMessage): Promise<boolean> => {
      if (pullingId !== null || sending) return false;
      hapticTap();
      setPullingId(msg.id);
      setPullErrorId(null);
      setPullErrorKind(null);
      try {
        // No client-side race timeout here: the previous 20s bound
        // abandoned pulls that were merely slow (Render cold-start
        // wake exceeds 20s), turning working pulls into silent
        // failures (device report: panel item taps did nothing,
        // previously slid in). The strip/panel stay usable during
        // a long pull now (items disable, chrome doesn't), so
        // waiting for the fetch to settle is safe.
        const pullOnce = () =>
          api<InboxPullResponse>("/api/miniapp/inbox/pull", {
            method: "POST",
            body: JSON.stringify({ id: msg.id }),
          });
        let res: InboxPullResponse;
        try {
          res = await pullOnce();
        } catch (firstError) {
          // POSTs get no auto-retry from the api client (only GETs
          // recover from a stale session). A 401 here means ensure()
          // handed back a dead cached token while the session was
          // otherwise renewable — clear and retry once. Claim-first
          // semantics make the retry safe: a pre-handler 401 cannot
          // have claimed the row, and a post-claim 409 on retry
          // lands in the conflict hint path below.
          const status = (firstError as { status?: unknown } | null)?.status;
          if (status !== 401) throw firstError;
          await sessionManager.clear().catch(() => undefined);
          res = await pullOnce();
        }
        const pullTs = Date.now();
        scheduledKeysRef.current.add(`assistant:${res.message.text}`);
        setMessages((prev) =>
          prev.some((m) => m.id === res.message.id)
            ? prev
            : [
                ...prev,
                {
                  id: res.message.id,
                  role: "assistant" as const,
                  text: res.message.text,
                  blocks: asBlocks(res.message.blocks),
                  // Matches the history row the server just inserted
                  // (its created_at is the pull instant), so the
                  // bubble keeps one stable time across reloads.
                  ts: pullTs,
                  scheduled: true,
                  enterAnim: true,
                },
              ],
        );
        stickRef.current = true;
        setTimeout(() => listRef.current?.scrollToEnd({ animated: !reduceMotion }), 140);
        setTimeout(() => persistLastSeen(), 250);
        // Remove locally only on success. The previous always-filter
        // in finally made the strip text flip-flop on every failed
        // pull over a poor connection (locally filtered → generic
        // label, refetch restores → title label, repeat per tap —
        // device recording). On failure the refetch below
        // reconciles with server truth without the flicker; a
        // response-lost-after-claim still converges via refetch.
        setPending((prev) => prev.filter((m) => m.id !== msg.id));
        return true;
      } catch (e) {
        // Server truth wins (409 race, offline): pending refetches below.
        // Preserve the scheduled label if the server claimed the row
        // but the response was lost: mirror its text derivation so
        // the history reload labels the bubble correctly. Harmless
        // when the pull never reached the server (no such row yet).
        const fallbackText = msg.body?.trim() || msg.title?.trim() || "StrideBot update";
        scheduledKeysRef.current.add(`assistant:${fallbackText}`);
        // Recovery for lost responses: the server claims first and
        // inserts history before responding, so a pull whose
        // response is lost/truncated in transit (Render log shows
        // the 200) actually succeeded server-side. Re-read the
        // history tail and append the pulled row if present —
        // scoped to this delivery's exact text to avoid dupes.
        try {
          const recovered = await loadHistory(50);
          const match = recovered.find((m) => m.role === "assistant" && m.text === fallbackText);
          if (match && !messagesRef.current.some((m) => m.role === "assistant" && m.text === fallbackText)) {
            setMessages((prev) =>
              prev.some((m) => m.id === match.id)
                ? prev
                : [...prev, { ...match, scheduled: true, enterAnim: true }],
            );
            stickRef.current = true;
            setTimeout(() => listRef.current?.scrollToEnd({ animated: !reduceMotion }), 140);
            return true;
          }
        } catch {
          // Offline: fall through to the categorized hint below.
        }
        const status = (e as { status?: unknown } | null)?.status;
        const statusNum = typeof status === "number" ? status : 0;
        let kind: "auth" | "conflict" | "gone" | "network" | "server" = "network";
        if (statusNum === 401) kind = "auth";
        else if (statusNum === 409) kind = "conflict";
        else if (statusNum === 404) kind = "gone";
        else if (statusNum >= 500) kind = "server";
        setPullErrorKind(kind);
        setPullErrorId(msg.id);
        return false;
      } finally {
        setPullingId(null);
        void refreshInboxUnread();
        void refreshPending();
      }
    },
    [pullingId, sending, refreshInboxUnread, refreshPending, persistLastSeen, reduceMotion, loadHistory],
  );

  const abortRef = useRef<AbortController | null>(null);
  // Abort the in-flight turn on unmount instead of streaming into a
  // dead screen (and holding the server's concurrency slot).
  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || sending) return;
      hapticTap();
      // Only clear the composer when what's being sent IS the draft —
      // programmatic sends (button actions like /help) must not eat
      // text the user is still typing.
      if (chatDraft.trim() === text) setChatDraft("");
      setSending(true);
      sendingRef.current = true;
      const myTurn = ++turnTokenRef.current;
      // Sending always re-engages following and anchors the
      // viewport on the just-sent message with the reply streaming
      // below it (device report: scrolled-up send left only the
      // typing dots peeking at the fold). Two-step: scroll to the
      // tail first so the new items are measured, then anchor on
      // the user bubble (viewPosition 0), retrying once.
      stickRef.current = true;
      anchorUntilRef.current = Date.now() + 1000;
      const userIndex = messagesRef.current.length;
      const anchorOnUserMessage = (retry: boolean) => {
        try {
          listRef.current?.scrollToIndex({ index: userIndex, viewPosition: 0, viewOffset: 8, animated: false });
        } catch {
          if (retry) {
            setTimeout(() => anchorOnUserMessage(false), 120);
          } else {
            listRef.current?.scrollToEnd({ animated: false });
          }
        }
      };
      setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: false });
        requestAnimationFrame(() => anchorOnUserMessage(true));
      }, 50);
      const assistantId = uid();
      const userMsgId = uid();
      const sendTs = Date.now();
      setMessages((prev) => [
        ...prev,
        { id: userMsgId, role: "user", text, blocks: [], ts: sendTs },
        { id: assistantId, role: "assistant", text: "", blocks: [], streaming: true, ts: sendTs },
      ]);
      const patchAssistant = (patch: (m: UiMessage) => UiMessage) =>
        setMessages((prev) => prev.map((m) => (m.id === assistantId ? patch(m) : m)));
      const controller = new AbortController();
      abortRef.current = controller;
      // Hard ceiling: the backend budget is ~70s (nginx cuts at 90s);
      // a hung connection must not wedge `sending` forever.
      const ceiling = setTimeout(() => controller.abort(), 110_000);
      // Coalesce deltas to ~30fps state updates (smoothness pass):
      // one setState per SSE delta re-laid-out the bubble dozens of
      // times a second and read as stepping on device.
      const batcher = createDeltaBatcher((t) => patchAssistant((m) => ({ ...m, text: m.text + t })));
      try {
        await sendChatMessage(
          text,
          (ev: ChatStreamEvent) => {
            if (ev.type === "delta") {
              batcher.push(ev.text);
            } else if (ev.type === "done") {
              // Flush (don't drop) any pending tail: if a done event
              // ever arrived without full text, the fallback below
              // reads m.text and must already include it. When
              // ev.text is present it simply overwrites.
              batcher.flush();
              patchAssistant((m) => ({
                ...m,
                text: ev.text || m.text,
                blocks: ev.blocks ?? [],
                streaming: false,
                ts: Date.now(),
              }));
            } else if (ev.type === "error") {
              hapticError();
              batcher.dispose();
              // Spec §3.4: on error the client DISCARDS partial deltas —
              // the gate may have stopped the stream precisely because
              // the accumulated text turned advice-shaped.
              patchAssistant((m) => ({
                ...m,
                role: "error",
                streaming: false,
                blocks: [],
                ts: Date.now(),
                text: ev.message || "Something went wrong.",
              }));
            }
          },
          undefined,
          controller.signal,
        );
        batcher.flush();
        patchAssistant((m) => ({ ...m, streaming: false }));
      } catch (e) {
        hapticError();
        batcher.dispose();
        const aborted = e instanceof Error && e.name === "AbortError";
        patchAssistant((m) => ({
          ...m,
          role: "error",
          streaming: false,
          blocks: [],
          ts: Date.now(),
          text: aborted ? "That took too long — please try again." : friendlyErrorMessage(e),
        }));
      } finally {
        batcher.dispose();
        clearTimeout(ceiling);
        if (abortRef.current === controller) abortRef.current = null;
        setSending(false);
        // Settle exactly at the bottom once the turn ends: scroll on
        // the next frame AND shortly after, because the streaming ->
        // settled blocks swap (table layout + copy row) can land a
        // frame later and grow the content past the first scroll.
        requestAnimationFrame(() => {
          if (stickRef.current) listRef.current?.scrollToEnd({ animated: false });
        });
        setTimeout(() => {
          if (stickRef.current) listRef.current?.scrollToEnd({ animated: false });
        }, 150);
        // Keep the turn-in-flight scroll guard up through the settle
        // window (blocks swap + copy row land here); a new turn that
        // started meanwhile owns the flag via its token.
        setTimeout(() => {
          if (turnTokenRef.current === myTurn) {
            sendingRef.current = false;
            // The settle scrolls above are swallowed by onScroll's
            // turn-in-flight guard, so advance the seen-watermark
            // explicitly once the grace window ends — otherwise the
            // next open would tag this very exchange as "New".
            persistLastSeen();
          }
        }, 600);
      }
    },
    [sending, setChatDraft, chatDraft, persistLastSeen],
  );

  // Full Telegram command catalog for the palette (server-derived
  // from COMMAND_CATALOG, tier-annotated with locked flags).
  // Falls back to the static curated list until it arrives or when
  // offline / on an old backend.
  const [catalog, setCatalog] = useState<CommandSuggestion[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      api<{
        commands?: { template?: string; description?: string; locked?: boolean }[];
      }>("/api/miniapp/commands")
        .then((r) => {
          if (!alive || !r.commands?.length) return;
          setCatalog(
            r.commands
              .map((c) => ({
                command: c.template ?? "",
                label: c.description ?? "",
                locked: c.locked === true,
              }))
              .filter((c) => c.command.startsWith("/")),
          );
        })
        .catch(() => {});
    };
    load();
    // Tier can change while this screen stays mounted (upgrade in
    // Settings, store purchase sheet): refresh locks on foreground.
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") load();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  const commandSuggestions = catalog ?? COMMAND_SUGGESTIONS;

  // Enter/send-button shared submit: a bare command prefix
  // completes to the palette's first match (OpenCode-style);
  // anything else (args typed, normal text) sends.
  const submitDraft = useCallback(() => {
    const completion = pickCommandCompletion(chatDraft, commandSuggestions);
    if (completion !== null) {
      setChatDraft(completion);
      return;
    }
    void send(chatDraft);
  }, [chatDraft, send, setChatDraft, commandSuggestions]);

  // Backend button actions: Telegram callbacks map client-side
  // (settings_main navigates; help_main asks /help in chat); plain
  // string actions are sent as the next message.
  const handleButton = useCallback(
    (button: { label: string; action: unknown }) => {
      const action = button.action as { kind?: string; data?: string } | string | null;
      if (action && typeof action === "object" && action.kind === "callback") {
        if (action.data === "settings_main") {
          setMode("app");
          setAppScreen("settings");
          return;
        }
        if (action.data === "help_main") {
          void send("/help");
          return;
        }
        void send(button.label);
        return;
      }
      void send(typeof action === "string" && action ? action : button.label);
    },
    [send, setMode, setAppScreen],
  );

  // Copy a finished assistant answer (plain text) to the clipboard.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );
  const copyMessage = useCallback(async (item: UiMessage) => {
    try {
      await Clipboard.setStringAsync(item.text);
    } catch {
      return;
    }
    setCopiedId(item.id);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedId(null), 1600);
  }, []);

  // Deep-link / push prefill fills the DRAFT only — never auto-sends.
  // A crafted stridebot://chat?message=/forget link must not be able
  // to make the bot execute a command as the user; they press send.
  useEffect(() => {
    if (chatPrefill) {
      setChatDraft(chatPrefill);
      setChatPrefill(null);
    }
  }, [chatPrefill, setChatPrefill, setChatDraft]);

  const suggestions = filterCommands(chatDraft, commandSuggestions);

  if (loading) return <LoadingView label="Loading conversation…" />;

  const pendingCount = Math.max(inboxUnread, pending.length);
  const latestPending = pending[0];
  const latestMeta = latestPending
    ? latestPending.created_at
      ? `${latestPending.title} · ${timeAgo(latestPending.created_at)}`
      : latestPending.title
    : "";
  // Strip presentation rules live in scheduledStripState (pure,
  // unit-tested): compact logo-only idle, compact Working… while
  // streaming, expanded full-width bar only with pending updates.
  const strip = scheduledStripState({
    sending,
    pendingCount,
    pendingLength: pending.length,
    latestMeta,
    latestTitle: latestPending?.title ?? "",
  });
  const firstUnseenIdx = firstUnseenIndex(messages, unseenSince);
  const unseenBelow = firstUnseenIdx >= 0 ? messages.length - firstUnseenIdx : 0;

  return (
    <View style={{ flex: 1, backgroundColor: palette.bg }}>
      {/* Drawer-push wrapper: the scheduled panel slides in from the
          left and the whole chat (list + strip + composer) shifts
          right with it, exactly like the OpenCode/ChatGPT drawers —
          the composer is pushed, never covered. */}
      <Animated.View
        style={{
          flex: 1,
          paddingBottom: kbPadAnim,
          transform: [
            { translateX: panelAnim.interpolate({ inputRange: [0, 1], outputRange: [0, panelWidth] }) },
          ],
        }}
      >
      <View style={{ flex: 1 }}>
      <FlatList
        ref={listRef}
        style={{ opacity: initialPositioned ? 1 : 0 }}
        pointerEvents={initialPositioned ? undefined : "none"}
        onLayout={(e) => {
          viewportHeightRef.current = e.nativeEvent.layout.height;
        }}
        keyboardDismissMode="none"
        keyboardShouldPersistTaps="handled"
        data={messages}
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ paddingHorizontal: CHAT_LIST_PADDING_X, paddingVertical: 16, gap: 12, flexGrow: 1 }}
        initialNumToRender={15}
        initialScrollIndex={messages.length > 0 ? messages.length - 1 : undefined}
        maxToRenderPerBatch={10}
        windowSize={7}
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        onScrollToIndexFailed={(info) => {
          // Anchor target not measured yet (failure is async, not a
          // throw): estimate-jump near the index so it renders,
          // then retry the precise anchor once measured. The
          // initial-position scroll retries bottom-aligned.
          const isInitial = initialScrollPendingRef.current;
          listRef.current?.scrollToOffset({
            offset: info.averageItemLength * info.index,
            animated: false,
          });
          setTimeout(() => {
            try {
              listRef.current?.scrollToIndex({
                index: info.index,
                viewPosition: isInitial ? 1 : 0,
                viewOffset: isInitial ? 0 : 8,
                animated: false,
              });
            } catch {
              listRef.current?.scrollToEnd({ animated: false });
            } finally {
              // Keep the flag set for initial retries: the data
              // swap re-assert may still need it (bottom-aligned
              // retry above). onScrollBeginDrag clears it for good.
              if (!isInitial) initialScrollPendingRef.current = false;
            }
          }, 120);
        }}
        onScrollBeginDrag={() => {
          userScrolledRef.current = true;
          initialScrollPendingRef.current = false;
          markInitialPositioned();
        }}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          const y = contentOffset.y;
          const prevY = lastOffsetRef.current;
          lastOffsetRef.current = y;
          if (Date.now() < anchorUntilRef.current) {
            stickRef.current = true;
            return;
          }
          // Turn in flight + offset not moving up: this scroll event
          // is content growth (streaming ticks, the settle blocks
          // swap), not a user scroll-up — the distance check below
          // would misread the growth spike (>120px) as scrolled-up
          // and unstick, leaving the tail clipped behind the
          // composer forever (measured: gap stuck at ~148px).
          // Zero tolerance on purpose: any decrease falls through to
          // stickAfterScroll (its own 8px clamp tolerance + distance
          // hysteresis), so even a slow deliberate drag unsticks
          // cumulatively instead of being fought event-by-event.
          if (sendingRef.current && y >= prevY) {
            stickRef.current = true;
            return;
          }
          // Reading history upward raises the scrolling date pill;
          // downward jumps are programmatic follows/settles and
          // must not flash it. Works for touch drags and wheel alike.
          if (y < prevY && y > 24) {
            setStickyVisible(true);
            scheduleStickyHide();
          } else if (y <= 24) {
            // At the content top the inline day chip already shows
            // the date; a sticky pill would just double it.
            setStickyVisible(false);
          }
          const distance = contentSize.height - (y + layoutMeasurement.height);
          stickRef.current = stickAfterScroll(prevY, y, distance, kbHeightRef.current, stickRef.current);
          // Reaching the bottom marks everything up to the newest
          // message as seen (advances the "New" watermark).
          if (distance < 24) persistLastSeen();
          if (!initialPositionedRef.current && initialScrollPendingRef.current && distance < 24) {
            markInitialPositioned();
          }
          // Scroll-to-latest pill visibility, with hysteresis so
          // it doesn't flicker around the threshold.
          if (distance > 320) {
            setShowScrollDown((prev) => (prev ? prev : true));
          } else if (distance < 160) {
            setShowScrollDown((prev) => (prev ? false : prev));
          }
        }}
        scrollEventThrottle={100}
        viewabilityConfigCallbackPairs={viewabilityConfigCallbackPairs}
        onContentSizeChange={(_contentWidth, contentHeight) => {
          // Positioning convergence (see initialPositioned): cells
          // near the end are still unmeasured, so the true content
          // height grows toward its final value over several
          // layout passes. Re-scroll to the growing end each time
          // while invisible; short threads that fit the viewport
          // are positioned immediately.
          if (!initialPositionedRef.current && !userScrolledRef.current) {
            if (contentHeight <= viewportHeightRef.current) {
              markInitialPositioned();
            } else {
              listRef.current?.scrollToEnd({ animated: false });
            }
            return;
          }
          // Follow the tail instantly while sticking. The previous
          // throttled ANIMATED follow perpetually lagged growth,
          // leaving the newest line half-clipped behind the composer
          // (device report: streaming not really visible), and the
          // 1s anchor suppression hid fast-start replies entirely.
          // Instant scroll is safe here: delta batching already
          // coalesces updates to ~30fps, growth is incremental, and
          // content shorter than the viewport doesn't scroll at all
          // (the send-anchor position is preserved for short replies).
          if (!stickRef.current) return;
          listRef.current?.scrollToEnd({ animated: false });
        }}
        ListHeaderComponent={
          messages.length >= limit ? (
            <Pressable
              disabled={sending}
              accessibilityState={{ disabled: sending }}
              onPress={async () => {
                // Replacing the whole list mid-stream would wipe the
                // in-flight assistant bubble; the button hides behind
                // the disabled state until the turn settles.
                if (sending) return;
                const next = limit + 50;
                setLimit(next);
                try {
                  setMessages(await loadHistory(next));
                } catch {
                  /* keep current messages */
                }
              }}
              style={{ alignItems: "center", paddingVertical: 4 }}
            >
              <Text style={{ color: palette.brandOnTint, fontWeight: "700" }}>Load older messages</Text>
            </Pressable>
          ) : undefined
        }
        ListEmptyComponent={
          error ? (
            <ErrorBox message={error} />
          ) : (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 48 }}>
              <View accessibilityElementsHidden style={{ marginBottom: 4 }}>
                <BrandMark size={56} />
              </View>
              <Text style={[styles.body, { fontWeight: "800", fontSize: 17 }]}>Chat with StrideBot</Text>
              <Text style={[styles.hint, { textAlign: "center" }]}>
                Ask about markets, your portfolio, or anything else.
              </Text>
            </View>
          )
        }
        renderItem={({ item, index }) => (
          <ChatRow
            item={item}
            copied={copiedId === item.id}
            onCopy={copyMessage}
            onAction={handleButton}
            reduceMotion={reduceMotion}
            dayLabelText={daySeparatorLabel(index > 0 ? messages[index - 1].ts : undefined, item.ts)}
            showNewDivider={index === firstUnseenIdx}
          />
        )}
      />
      {stickyVisible && stickyDay ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 8, left: 0, right: 0, alignItems: "center" }}>
          <View
            style={{
              backgroundColor: palette.surface2,
              borderRadius: 999,
              paddingHorizontal: 12,
              paddingVertical: 5,
              shadowColor: "#000000",
              shadowOpacity: 0.18,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 2 },
              elevation: 4,
            }}
          >
            <Text style={{ color: palette.hint, fontSize: 12, fontWeight: "700" }}>{stickyDay}</Text>
          </View>
        </View>
      ) : null}
      {showScrollDown ? (
        <FadeIn
          style={{
            position: "absolute",
            right: 16,
            bottom: 12,
            zIndex: 5,
          }}
        >
          <Pressable
            testID="chat-scroll-down"
            accessibilityRole="button"
            accessibilityLabel="Scroll to latest message"
            onPress={() => {
              stickRef.current = true;
              markInitialPositioned();
              // Bottom-align intent for the async failure retry:
              // onScrollToIndexFailed reads this flag to choose
              // viewPosition 1 (last item at bottom) vs 0.
              initialScrollPendingRef.current = true;
              try {
                listRef.current?.scrollToIndex({
                  index: messagesRef.current.length - 1,
                  viewPosition: 1,
                  animated: !reduceMotion,
                });
              } catch {
                listRef.current?.scrollToEnd({ animated: !reduceMotion });
              }
              setShowScrollDown(false);
            }}
            style={({ pressed }) => ({
              width: 44,
              height: 44,
              borderRadius: 999,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: palette.surface2,
              shadowColor: "#000000",
              shadowOpacity: 0.22,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: 2 },
              elevation: 5,
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <Ionicons name="arrow-down" size={20} color={palette.text} />
            {unseenBelow > 0 ? (
              <View
                style={{
                  position: "absolute",
                  top: -5,
                  right: -5,
                  minWidth: 18,
                  height: 18,
                  borderRadius: 999,
                  backgroundColor: palette.brand,
                  alignItems: "center",
                  justifyContent: "center",
                  paddingHorizontal: 4,
                }}
              >
                <Text style={{ color: palette.brandInk, fontSize: 10, fontWeight: "800" }}>
                  {unseenBelow > 99 ? "99+" : unseenBelow}
                </Text>
              </View>
            ) : null}
          </Pressable>
        </FadeIn>
      ) : null}
      </View>

      {/* Status strip (OpenCode "Working" row): ALWAYS visible by
          design (device report) — the persistent StrideBot-logo row
          above the composer is the standing entry point for
          checking the schedule. Compact by default: logo-only
          when idle, logo + "Working…" while streaming. It expands
          to the full-width bar (newest delivery preview + count
          badge + chevron) only when scheduled updates are pending.
          Tapping always opens the side panel so the user can
          see the schedule and pick which delivery to pull into
          the thread (device report: the old one-pending direct
          pull silently failed on poor connections and gave no
          way to browse the schedule). */}
        <Pressable
          testID="scheduled-strip"
          accessibilityRole="button"
          accessibilityLabel={strip.accessibilityLabel}
          // The compact pill is 34dp tall / ~42dp wide (logo-only):
          // slop brings its touch target to ~50x58 without growing
          // the visual pill.
          hitSlop={8}
          accessibilityState={{ disabled: sending }}
          disabled={sending}
          onPress={() => {
            // Always open the schedule panel: the user picks which
            // delivery to view (see strip comment above).
            openPanel();
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            // Compact (shrink-wrap to logo / logo+Working…) unless
            // there are scheduled updates to act on.
            alignSelf: strip.expanded ? "stretch" : "flex-start",
            gap: 9,
            marginHorizontal: 12,
            marginBottom: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 999,
            backgroundColor: palette.surface2,
            opacity: pullingId !== null ? 0.7 : 1,
          }}
        >
          <Animated.View style={{ opacity: sending ? pulseAnim : 1 }}>
            <BrandMark size={18} />
          </Animated.View>
          {strip.text ? (
            <Text
              numberOfLines={1}
              style={{
                // Flex only when expanded: in the shrink-wrapped
                // compact pill the label takes its intrinsic width.
                ...(strip.expanded ? { flex: 1 } : null),
                minWidth: 0,
                color: palette.text,
                fontFamily: "Inter",
                fontSize: 13,
                fontWeight: "600",
              }}
            >
              {strip.text}
            </Text>
          ) : null}
          {!sending && pendingCount > 1 ? (
            <View
              style={{
                backgroundColor: palette.brand,
                borderRadius: 999,
                paddingHorizontal: 7,
                paddingVertical: 1,
              }}
            >
              <Text style={{ color: palette.brandInk, fontFamily: "Inter", fontSize: 11, fontWeight: "800" }}>
                {pendingCount}
              </Text>
            </View>
          ) : null}
          {strip.expanded ? <Ionicons name="chevron-forward" size={15} color={palette.hint} /> : null}
        </Pressable>

      {/* Command palette (OpenCode iOS style): floating popover
          anchored above the composer instead of an in-flow chip
          strip that shoved the list up and clipped at the fold.
          First row is the highlighted default selection. */}
      <View
        style={{
          position: "relative",
          backgroundColor: palette.surface,
        }}
      >
      {suggestions.length > 0 ? (
        <FadeIn
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: "100%",
            maxHeight: 320,
            backgroundColor: palette.surface,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: palette.surface2,
            borderBottomWidth: 0,
            shadowColor: "#000",
            shadowOpacity: 0.18,
            shadowRadius: 14,
            shadowOffset: { width: 0, height: -4 },
            elevation: 10,
            zIndex: 20,
            overflow: "hidden",
          }}
        >
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: 6 }}>
            {suggestions.map((s, i) => {
              const [word, ...rest] = s.command.trim().split(" ");
              return (
                <Pressable
                  key={s.command}
                  accessibilityRole="button"
                  accessibilityLabel={`${s.command.trim()} — ${s.label}${s.locked ? " (Premium feature)" : ""}`}
                  onPress={() => setChatDraft(s.command.endsWith(" ") ? s.command : `${s.command} `)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    marginHorizontal: 8,
                    marginVertical: 1,
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    borderRadius: 12,
                    backgroundColor: i === 0 ? palette.surface2 : "transparent",
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <View
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 6,
                      backgroundColor: palette.text,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Text style={{ color: palette.bg, fontFamily: "Inter", fontSize: 13, fontWeight: "800" }}>/</Text>
                  </View>
                  <Text style={{ color: palette.text, fontFamily: "Inter", fontSize: 14, fontWeight: "700", flexShrink: 0 }} numberOfLines={1}>
                    {word}
                    {rest.length > 0 ? <Text style={{ color: palette.hint, fontWeight: "600" }}> {rest.join(" ")}</Text> : null}
                  </Text>
                  {s.locked ? <Ionicons name="lock-closed" size={12} color={palette.hint} /> : null}
                  <Text style={{ color: palette.hint, fontFamily: "Inter", fontSize: 13, flex: 1, textAlign: "right" }} numberOfLines={1}>
                    {s.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </FadeIn>
      ) : null}

      {/* Composer bar (redesign): surface bar with an inset pill
          input and the send button integrated at its right end.
          The bar is always surface-coloured; the pill (surface2)
          reads as inset in both themes. Bottom padding adds the
          home-indicator inset only while the keyboard is closed
          (the animated keyboard padding already accounts for it
          when open). */}
      <View
        style={{
          paddingHorizontal: 12,
          paddingTop: 8,
          paddingBottom: 12 + (kbShown ? 0 : insets.bottom),
          borderTopWidth: suggestions.length > 0 ? 0 : StyleSheet.hairlineWidth,
          borderTopColor: palette.surface2,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-end",
            backgroundColor: palette.surface2,
            borderRadius: 24,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: `${palette.hint}55`,
            paddingLeft: 16,
            paddingRight: 4,
            paddingVertical: 4,
          }}
        >
          <TextInput
            testID="chat-composer"
            value={chatDraft}
            onChangeText={setChatDraft}
            accessibilityLabel="Message StrideBot"
            placeholder="Message StrideBot…"
            placeholderTextColor={palette.hint}
            multiline
            // NO numberOfLines here: on Android RN maps it to
            // EditText.setLines(n), which sets maxLines too — {1}
            // hard-capped the composer at one line and long drafts
            // scrolled out of view (device report). Omitting it lets
            // the input grow with content; style maxHeight caps it
            // at ~6 lines, then the input scrolls internally.
            maxLength={4000}
            onContentSizeChange={(e) => {
              if (Platform.OS !== "android") {
                setComposerHeight(composerHeightFromContent(e.nativeEvent.contentSize.height));
              }
            }}
            style={{
              flex: 1,
              color: palette.text,
              fontFamily: "Inter",
              fontSize: 15,
              lineHeight: 20,
              // Android: no pinned height (native auto-grow/shrink);
              // iOS/web: pinned from the content-size event above.
              height: Platform.OS === "android" ? undefined : composerHeight,
              maxHeight: COMPOSER_MAX_HEIGHT,
              paddingVertical: 8,
              paddingHorizontal: 0,
              // RN Web renders a native focus outline around the
              // textarea that crosses the pill edge; suppress it
              // (the pill itself is the visual field boundary).
              outlineStyle: "none",
            } as never}
            onSubmitEditing={submitDraft}
            returnKeyType="send"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityState={{ disabled: sending || !chatDraft.trim() }}
            onPress={submitDraft}
            disabled={sending || !chatDraft.trim()}
            hitSlop={6}
            style={({ pressed }) => ({
              width: 36,
              height: 36,
              borderRadius: 999,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 2,
              backgroundColor: !sending && chatDraft.trim() ? palette.brand : "transparent",
              opacity: pressed ? 0.75 : 1,
            })}
          >
            {/* Vector icon, not a ↑ text glyph: the unicode arrow
                fell back to a broken "ij" glyph in the Android
                system font on device (device report). */}
            <Ionicons
              name="arrow-up"
              size={19}
              color={!sending && chatDraft.trim() ? palette.brandInk : palette.hint}
            />
          </Pressable>
        </View>
      </View>
      </View>
      </Animated.View>

      {/* Scheduled side panel: when several deliveries are pending,
          the strip opens this instead of guessing — pick one and it
          pulls into the thread as a bot message. */}
      {panelMounted ? (
        <View
          testID="scheduled-panel"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            flexDirection: "row",
            justifyContent: "flex-start",
          }}
        >
          <Animated.View
            style={{
              width: panelWidth,
              backgroundColor: palette.surface,
              borderRightWidth: StyleSheet.hairlineWidth,
              borderRightColor: palette.surface2,
              transform: [
                { translateX: panelAnim.interpolate({ inputRange: [0, 1], outputRange: [-panelWidth, 0] }) },
              ],
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 16,
                paddingVertical: 14,
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: palette.surface2,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Ionicons name="time-outline" size={18} color={palette.brandOnTint} />
                <Text style={{ color: palette.text, fontFamily: "Inter", fontSize: 16, fontWeight: "800" }}>
                  Scheduled updates
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close scheduled updates"
                onPress={closePanel}
                hitSlop={8}
                style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
              >
                <Ionicons name="close" size={20} color={palette.hint} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={{ padding: 12, gap: 10 }}>
              {pending.length === 0 ? (
                <Text style={[styles.hint, { textAlign: "center", paddingVertical: 24 }]}>
                  No pending updates
                </Text>
              ) : (
                pending.map((msg) => (
                  <Pressable
                    key={msg.id}
                    testID={`scheduled-item-${msg.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`${msg.title}. Activate to view in chat`}
                    disabled={pullingId !== null}
                    onPress={() => {
                      // Close only on success: a failed pull (poor
                      // connection) keeps the panel open on the item
                      // so the user can retry or close manually.
                      void pullMessage(msg).then((ok) => {
                        if (ok) closePanel();
                      });
                    }}
                    style={({ pressed }) => [
                      styles.card,
                      { borderLeftWidth: 3, borderLeftColor: palette.brand },
                      pressed ? { opacity: 0.8 } : null,
                      pullingId === msg.id ? { opacity: 0.6 } : null,
                    ]}
                  >
                    <View style={{ flexDirection: "row", gap: 11 }}>
                      <View
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: 18,
                          backgroundColor: palette.brand,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Ionicons name={inboxKindIcon(msg.kind)} size={18} color={palette.brandInk} />
                      </View>
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text
                          style={[styles.body, { fontWeight: "800", fontSize: 15 }]}
                          numberOfLines={2}
                        >
                          {msg.title}
                        </Text>
                        <Text
                          style={[styles.body, { fontSize: 14, lineHeight: 19 }]}
                          numberOfLines={3}
                        >
                          {msg.body}
                        </Text>
                        <Text style={[styles.hint, { fontSize: 12 }]}>
                          {msg.created_at ? timeAgo(msg.created_at) : ""}
                        </Text>
                        {pullErrorId === msg.id ? (
                          <Text style={{ color: palette.loss, fontSize: 12 }}>
                            {
                              {
                                auth: "Session expired — reopen the app to sign in again, then tap to retry.",
                                conflict: "Already in your chat — close this panel to see it.",
                                gone: "This update is no longer available.",
                                server: "StrideBot couldn't load this update (server error) — tap to retry.",
                                network: "Couldn't load this update — check your connection and tap to retry.",
                              }[pullErrorKind ?? "network"]
                            }
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  </Pressable>
                ))
              )}
            </ScrollView>
          </Animated.View>
          {/* Tap-catcher over the peeked (shifted) content only —
              no dim layer: like the reference drawers, the chat
              stays fully visible at the right edge. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close scheduled updates"
            onPress={closePanel}
            style={{ position: "absolute", top: 0, bottom: 0, left: panelWidth, right: 0 }}
          />
        </View>
      ) : null}
    </View>
  );
}
