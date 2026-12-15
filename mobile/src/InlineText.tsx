import React, { useState } from "react";
import { StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import * as Linking from "expo-linking";
import { useShell } from "./store";
import { Ionicons } from "@expo/vector-icons";
import { blockquoteContent, bulletLine, headingLevel, isDividerLine, isEvidenceMarkerLine, lastContentLineIndex, parseInlineCached, streamingWordTokens, tailFadeOpacity, type InlineSpan } from "./inlineMarkdown";

function Span({ span, base }: { span: InlineSpan; base: TextStyle }) {
  const { palette } = useShell();
  const [revealed, setRevealed] = useState(false);
  const deco: string[] = [];
  if (span.strike) deco.push("line-through");
  if (span.underline || span.link) deco.push("underline");
  const baseSize = typeof base.fontSize === "number" ? base.fontSize : 15;
  const style: TextStyle = {
    ...base,
    ...(span.bold ? { fontWeight: "800" } : null),
    ...(span.italic ? { fontStyle: "italic" } : null),
    ...(deco.length > 0 ? { textDecorationLine: deco.join(" ") as TextStyle["textDecorationLine"] } : null),
    ...(span.mark ? { backgroundColor: `${palette.brand}2e` } : null),
    ...(span.sub || span.sup ? { fontSize: Math.max(9, baseSize - 4) } : null),
    ...(span.code
      ? {
          fontFamily: "monospace",
          fontSize: baseSize - 1,
          backgroundColor: palette.surface,
          color: palette.text,
        }
      : null),
    ...(span.link ? { color: palette.brandOnTint } : null),
  };
  const masked = span.spoiler && !revealed;
  return (
    <Text
      style={style}
      {...(span.link
        ? {
            accessibilityRole: "link" as const,
            onPress: () => {
              void Linking.openURL(span.link as string);
            },
          }
        : span.spoiler
          ? {
              accessibilityRole: "button" as const,
              accessibilityLabel: revealed ? "Spoiler revealed" : "Reveal spoiler",
              onPress: () => setRevealed((r) => !r),
            }
          : null)}
    >
      {masked ? "••••••••" : span.text}
    </Text>
  );
}

const LAYOUT_KEYS = new Set([
  "flex",
  "flexGrow",
  "flexShrink",
  "minWidth",
  "maxWidth",
  "width",
  "height",
  "alignSelf",
  "marginLeft",
  "marginRight",
  "marginTop",
  "marginBottom",
  "paddingLeft",
  "paddingRight",
  "paddingTop",
  "paddingBottom",
  // Table cell dividers land on the root View, not per-line Text.
  "borderRightWidth",
  "borderRightColor",
]);

/**
 * Renders one assistant text block: markdown-ish spans (bold/italic/
 * code/strike/links), heading lines, and list items as real bullets
 * with a hanging indent (device report: raw `*`/`-` markers were
 * showing). Bare 【EVIDENCE】 citation lines the model echoes are
 * stripped. Link taps are gated by parseInline -> isOpenableUrl
 * (backend scheme allowlist). Layout-ish style keys (flex/minWidth
 * from table cells) land on the root View; text keys go per-line.
 */
export function InlineText({
  text,
  style,
  streaming = false,
}: {
  text: string;
  style?: StyleProp<TextStyle>;
  /** Streaming tail fade: newest words render translucent and
   * solidify as more arrive (smoothness pass; static opacity per
   * position, so list recycling can't replay it). */
  streaming?: boolean;
}) {
  const { palette } = useShell();
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const rootStyle: ViewStyle = {};
  const textStyle: TextStyle = {};
  for (const [k, v] of Object.entries(flat)) {
    if (LAYOUT_KEYS.has(k)) (rootStyle as Record<string, unknown>)[k] = v;
    else (textStyle as Record<string, unknown>)[k] = v;
  }
  const lines = text.split("\n").filter((l) => !isEvidenceMarkerLine(l));
  return (
    <View style={rootStyle}>
      {lines.map((line, li) => {
        if (lines.length > 1 && isDividerLine(line)) {
          return (
            <View
              key={li}
              style={{
                height: StyleSheet.hairlineWidth,
                backgroundColor: `${palette.hint}59`,
                marginVertical: 10,
              }}
            />
          );
        }
        const bullet = bulletLine(line);
        const quote = bullet ? null : blockquoteContent(line);
        const level = bullet || quote !== null ? 0 : headingLevel(line);
        const content = bullet ? bullet.content : quote !== null ? quote : level ? line.replace(/^#{1,6}\s+/, "") : line;
        const spans = parseInlineCached(content);
        const lineStyle: TextStyle = level
          ? { fontWeight: "800", fontSize: (typeof flat.fontSize === "number" ? flat.fontSize : 15) + (level <= 2 ? 3 : 1) }
          : {};
        const base = { ...textStyle, ...lineStyle };
        const isLastLine = li === lastContentLineIndex(lines);
        let rendered: React.ReactNode[];
        if (streaming && isLastLine && spans.length > 0) {
          // Word-tokenize the last line; newest words fade in.
          // A token's fade is positioned by its LAST word, so a
          // multi-word spoiler token fades as one unit.
          const tokens = streamingWordTokens(spans);
          const totalWords = tokens.reduce((n, t) => n + t.words, 0);
          let seenWords = 0;
          rendered = tokens.map((t, ti) => {
            const fromEnd = t.words > 0 ? totalWords - seenWords - t.words : 99;
            seenWords += t.words;
            return (
              <Span
                key={ti}
                span={{ ...t.span, text: t.text, ...(level ? { bold: true } : null) }}
                base={{ ...base, opacity: tailFadeOpacity(fromEnd) }}
              />
            );
          });
        } else {
          rendered = spans.map((s, si) => (
            <Span key={si} span={level ? { ...s, bold: true } : s} base={base} />
          ));
        }
        if (bullet) {
          const done = bullet.task && bullet.checked;
          return (
            <View key={li} style={{ flexDirection: "row", paddingLeft: bullet.indent * 16 }}>
              {bullet.task ? (
                <View style={{ width: 22, paddingTop: 2 }}>
                  <Ionicons
                    name={bullet.checked ? "checkbox-outline" : "square-outline"}
                    size={16}
                    color={bullet.checked ? palette.brandOnTint : palette.hint}
                  />
                </View>
              ) : (
                <Text
                  style={{
                    ...base,
                    width: bullet.marker.length > 1 ? 30 : 17,
                    color: palette.brandOnTint,
                    fontWeight: "800",
                  }}
                >
                  {bullet.marker}
                </Text>
              )}
              <Text style={{ ...base, flex: 1, ...(done ? { color: palette.hint } : null) }}>
                {rendered.length > 0 ? rendered : " "}
              </Text>
            </View>
          );
        }
        if (quote !== null) {
          return (
            <View
              key={li}
              style={{
                borderLeftWidth: 3,
                borderLeftColor: palette.brandOnTint,
                paddingLeft: 10,
                marginVertical: 2,
              }}
            >
              <Text style={base}>{rendered.length > 0 ? rendered : " "}</Text>
            </View>
          );
        }
        return (
          <Text key={li} style={base}>
            {rendered.length > 0 ? rendered : " "}
          </Text>
        );
      })}
    </View>
  );
}
