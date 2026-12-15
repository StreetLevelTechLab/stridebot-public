import type { InsightItem, InsightsResponse, InsightsScope } from "@stridebot/contract/types";
import * as Linking from "expo-linking";
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { api } from "../api";
import { ErrorBox, FadeIn, LoadingView, ScreenScroll, Segmented, useStyles } from "../components";
import { isOpenableHttpUrl, timeAgo } from "../format";
import { useRefreshable } from "../hooks";
import { useShell } from "../store";

function InsightCard({ item }: { item: InsightItem }) {
  const styles = useStyles();
  const { palette } = useShell();
  const [expanded, setExpanded] = useState(false);
  // Only offer expand when the summary is long enough to actually clamp.
  const clampable = (item.summary?.length ?? 0) > 180;
  // Theme tokens (web var(--gain/loss/hint) parity) — hardcoded dark
  // hexes washed out in light mode.
  const sentimentColor =
    item.sentiment === "positive" ? palette.gain : item.sentiment === "negative" ? palette.loss : palette.hint;
  return (
    <Pressable
      accessibilityRole={clampable ? "button" : undefined}
      accessibilityLabel={clampable ? (expanded ? "Collapse insight" : "Expand insight") : undefined}
      onPress={() => {
        if (clampable) setExpanded((v) => !v);
      }}
      style={({ pressed }) => [styles.card, clampable && pressed ? { opacity: 0.85 } : null]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {item.category ? (
          <View style={{ backgroundColor: `${palette.brand}29`, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
            <Text
              style={{ color: palette.brandOnTint, fontFamily: "Inter", fontSize: 11, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.4 }}
            >
              {item.category}
            </Text>
          </View>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: sentimentColor }} />
          <Text style={styles.hint}>{item.sentiment}</Text>
        </View>
        <Text style={[styles.hint, { textTransform: "uppercase" }]}>
          {item.published ? timeAgo(item.published) : ""}
        </Text>
      </View>
      <Text style={[styles.body, { fontWeight: "700", fontSize: 16, lineHeight: 22 }]}>{item.title}</Text>
      {item.summary ? (
        <Text style={[styles.hint, { lineHeight: 20 }]} numberOfLines={expanded ? undefined : 3}>
          {item.summary}
        </Text>
      ) : null}
      {clampable ? (
        <View
          style={{
            alignSelf: "flex-start",
            backgroundColor: `${palette.brand}1F`,
            borderRadius: 999,
            paddingHorizontal: 12,
            paddingVertical: 5,
          }}
        >
          <Text style={{ color: palette.brandOnTint, fontFamily: "Inter", fontWeight: "700", fontSize: 12 }}>
            {expanded ? "Show less" : "Show more"}
          </Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <Text style={[styles.hint, { flex: 1 }]} numberOfLines={1}>{item.source}</Text>
        {isOpenableHttpUrl(item.url) ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Read article"
            onPress={(e) => {
              e.stopPropagation?.();
              void Linking.openURL(item.url as string);
            }}
            style={({ pressed }) => ({
              backgroundColor: `${palette.brand}2E`,
              borderRadius: 999,
              paddingHorizontal: 14,
              paddingVertical: 7,
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <Text style={{ color: palette.brandOnTint, fontFamily: "Inter", fontWeight: "800", fontSize: 13 }}>Read</Text>
          </Pressable>
        ) : null}
      </View>
    </Pressable>
  );
}

export function InsightsScreen() {
  const styles = useStyles();
  const { palette } = useShell();
  const [scope, setScope] = useState<InsightsScope>("global");
  // Remount cards on shuffle/scope change so a fresh sample starts
  // collapsed (web generation-key parity) instead of expanded state
  // carrying onto a different story at the same index.
  const [generation, setGeneration] = useState(0);
  const { data, error, loading, refreshing, refresh } = useRefreshable(() =>
    api<InsightsResponse>(`/api/miniapp/insights?scope=${scope}`),
  );

  // Scope switch refetches that sample (skip the mount run —
  // useRefreshable already loads once on mount).
  const firstScope = React.useRef(true);
  React.useEffect(() => {
    if (firstScope.current) {
      firstScope.current = false;
      return;
    }
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  // Only accept cached data once it arrived for the current scope
  // (web loadedScope parity): after a scope switch the previous
  // scope's cards must not render under the new scope (nor linger
  // beneath an error banner if the new fetch fails).
  const [loadedScope, setLoadedScope] = useState<InsightsScope | null>(null);
  const scopeRef = React.useRef(scope);
  scopeRef.current = scope;
  React.useEffect(() => {
    if (data) setLoadedScope(scopeRef.current);
  }, [data]);
  const items = loadedScope === scope ? (data?.items ?? null) : null;

  if (loading && !data) return <LoadingView label="Loading insights…" />;

  const shuffle = () => {
    setGeneration((g) => g + 1);
    void refresh();
  };

  return (
    <ScreenScroll refreshing={refreshing} onRefresh={refresh} scrollKey="insights">
      <Text style={styles.title}>Insights</Text>
      <Segmented
        stretch
        label="Insights scope"
        options={[
          { value: "global" as InsightsScope, label: "Global" },
          { value: "for_you" as InsightsScope, label: "For You" },
        ]}
        value={scope}
        onChange={(next) => {
          setGeneration((g) => g + 1);
          setScope(next);
        }}
      />
      {/* Web .insights-head parity: scope description + Shuffle pill. */}
      <View style={styles.row}>
        <Text style={[styles.hint, { flex: 1, lineHeight: 18 }]}>
          {scope === "for_you"
            ? "Summaries matching your watchlist and narratives."
            : "Market summaries from the news pipeline — a new mix every time."}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Shuffle insights"
          accessibilityState={{ disabled: refreshing }}
          disabled={refreshing}
          onPress={shuffle}
          style={({ pressed }) => ({
            backgroundColor: `${palette.brand}2E`,
            borderRadius: 999,
            paddingHorizontal: 14,
            paddingVertical: 7,
            opacity: refreshing ? 0.5 : pressed ? 0.8 : 1,
          })}
        >
          <Text style={{ color: palette.brandOnTint, fontFamily: "Inter", fontWeight: "800", fontSize: 13 }}>Shuffle</Text>
        </Pressable>
      </View>
      {error ? <ErrorBox message={error} /> : null}
      {items == null && !error ? <LoadingView label="Loading insights…" /> : null}
      {items != null && items.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.hint}>
            {scope === "for_you"
              ? "Nothing matches your watchlist or narratives yet. Try Global or add more assets to your watchlist."
              : "No news in the pipeline yet. Check back soon."}
          </Text>
        </View>
      ) : null}
      {items?.map((item, i) => (
        <FadeIn key={`${generation}-${i}`} index={i}>
          <InsightCard item={item} />
        </FadeIn>
      ))}
    </ScreenScroll>
  );
}
