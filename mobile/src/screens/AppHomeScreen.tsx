import type {
  BootstrapResponse,
  MarketResponse,
  MoversResponse,
  UserAvatarResponse,
  WatchlistResponse,
} from "@stridebot/contract/types";
import { Image } from "expo-image";
import React, { useEffect, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { api } from "../api";
import { AssetIcon } from "../AssetIcon";
import { BrandMark, ChangeText, ErrorBox, FadeIn, LoadingView, ScreenScroll, Segmented, useStyles } from "../components";
import { displaySymbol, fgColor, fgLabel, findMoverRow, fmtMoney, moversPages } from "../format";
import { useRefreshable } from "../hooks";
import { Sparkline } from "../Sparkline";
import { useShell } from "../store";

type ChartWindow = "1d" | "7d" | "30d";
const CHART_WINDOWS: { value: ChartWindow; label: string }[] = [
  { value: "1d", label: "1D" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
];
const WINDOW_CHIP: Record<string, string> = { "1d": "24h", "7d": "7d", "30d": "30d" };

const TIER_COLORS: Record<string, string> = {
  free: "#9ca3af",
  premium: "#f59e0b",
  admin: "#8b5cf6",
  scheduler: "#6b7280",
};

const FG_STOPS: [number, number, number][] = [
  [239, 68, 68],
  [245, 158, 11],
  [34, 197, 94],
];

/** N discrete slices approximating the web gauge's CSS gradient. */
function fgGradientColors(segments: number): string[] {
  const colors: string[] = [];
  for (let i = 0; i < segments; i++) {
    const t = segments === 1 ? 0 : i / (segments - 1);
    const [a, b] = t < 0.5 ? [FG_STOPS[0], FG_STOPS[1]] : [FG_STOPS[1], FG_STOPS[2]];
    const local = t < 0.5 ? t * 2 : (t - 0.5) * 2;
    const rgb = a.map((v, k) => Math.round(v + (b[k] - v) * local));
    colors.push(`rgb(${rgb[0]},${rgb[1]},${rgb[2]})`);
  }
  return colors;
}

/**
 * Hero-strip avatar: the user's own Telegram photo when the backend
 * has one (telegram-linked accounts), else the brand mark. Loads
 * independently of the home payload so a slow Bot API fetch never
 * blocks the screen; any failure keeps the brand mark.
 */
function HeroAvatar() {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<UserAvatarResponse>("/api/miniapp/user-avatar")
      .then((r) => {
        if (alive && r.avatar_data_url) setUri(r.avatar_data_url);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!uri) return <BrandMark size={44} />;
  return (
    <Image
      source={{ uri }}
      style={{ width: 44, height: 44, borderRadius: 22 }}
      contentFit="cover"
      accessibilityElementsHidden
      onError={() => setUri(null)}
    />
  );
}

interface HomeData {
  bootstrap: BootstrapResponse;
  market: MarketResponse;
  watchlist: WatchlistResponse;
  movers: MoversResponse | null;
}

async function loadStatic(): Promise<Omit<HomeData, "market">> {
  const [bootstrap, watchlist, movers] = await Promise.all([
    api<BootstrapResponse>("/api/miniapp/bootstrap"),
    api<WatchlistResponse>("/api/miniapp/watchlist"),
    api<MoversResponse>("/api/miniapp/movers").catch(() => null),
  ]);
  return { bootstrap, watchlist, movers };
}

function MoversCard({ movers }: { movers: MoversResponse }) {
  const styles = useStyles();
  const { palette } = useShell();
  const pages = moversPages(movers);
  const [pageId, setPageId] = useState(pages[0].id);
  const page = pages.find((p) => p.id === pageId) ?? pages[0];
  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{page.label}</Text>
      <Segmented
        stretch
        label="Movers category"
        options={pages.map((p) => ({ value: p.id, label: p.short }))}
        value={pageId}
        onChange={setPageId}
      />
      {page.rows.length === 0 ? (
        <Text style={styles.hint}>Prices temporarily unavailable</Text>
      ) : (
        page.rows.map((r) => {
          const display = displaySymbol(r.symbol, page.type);
          return (
            <View key={`${r.symbol}-${page.id}`} style={styles.row}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                <AssetIcon symbol={r.symbol} assetType={page.type} icon={r.icon} size={24} />
                <View>
                  <Text style={[styles.body, { fontWeight: "700" }]}>{display}</Text>
                  {r.name ? <Text style={styles.hint}>{r.name}</Text> : null}
                </View>
              </View>
              <Text
                style={[styles.body, { minWidth: 84, textAlign: "right", fontVariant: ["tabular-nums"] }]}
              >
                {fmtMoney(r.price, r.currency)}
              </Text>
              <View style={{ width: 86, alignItems: "flex-end" }}>
                <ChangeText value={r.change_24h} />
              </View>
            </View>
          );
        })
      )}
      <Text style={[styles.hint, { color: palette.hint }]}>Swipe categories above · prices may lag</Text>
    </View>
  );
}

export function AppHomeScreen() {
  const styles = useStyles();
  const { palette, adoptBackendTheme, themeChoice, setAppScreen } = useShell();
  const { width: windowWidth } = useWindowDimensions();
  const [chartWindow, setChartWindow] = useState<ChartWindow>("1d");
  const [marketAsset, setMarketAsset] = useState<"BTC" | "ETH">("BTC");
  // Split fetches: static endpoints load once; only the market
  // series depends on the chart window (previously a window switch
  // refetched bootstrap/watchlist/movers unnecessarily).
  const {
    data: staticData,
    error: staticError,
    loading: staticLoading,
    refreshing: staticRefreshing,
    refresh: refreshStatic,
  } = useRefreshable(loadStatic);
  const {
    data: marketData,
    error: marketError,
    loading: marketLoading,
    refreshing: marketRefreshing,
    refresh: refreshMarket,
  } = useRefreshable(() => api<MarketResponse>(`/api/miniapp/market?window=${chartWindow}`));

  const data: HomeData | null = staticData && marketData ? { ...staticData, market: marketData } : null;
  const error = staticError ?? marketError;
  const loading = staticLoading || marketLoading;
  const refreshing = staticRefreshing || marketRefreshing;
  const refresh = React.useCallback(() => {
    void refreshStatic();
    void refreshMarket();
  }, [refreshStatic, refreshMarket]);

  // Refetch only the market series when the window switch changes
  // (skip the mount run — useRefreshable already loads once).
  const firstWindow = React.useRef(true);
  useEffect(() => {
    if (firstWindow.current) {
      firstWindow.current = false;
      return;
    }
    void refreshMarket();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartWindow]);

  // Adopt the account's persisted theme on installs with no local pick
  // (web parity): effect-only, no loop — adoption never persists.
  const bootTheme = data?.bootstrap.theme;
  useEffect(() => {
    if (bootTheme === "dark" || bootTheme === "light" || bootTheme === "system") {
      adoptBackendTheme(bootTheme);
    }
  }, [bootTheme, adoptBackendTheme, themeChoice]);

  if (loading && !data) return <LoadingView label="Loading home…" />;
  if (!data) return <ScreenScroll scrollKey="home"><ErrorBox message={error ?? "Couldn't load home."} /></ScreenScroll>;

  const { bootstrap, market, watchlist, movers } = data;
  const tier = bootstrap.tier || "free";
  const tierColor = TIER_COLORS[tier] ?? TIER_COLORS.free;

  const heroSeries = market.series?.[marketAsset] ?? [];
  const heroFirst = heroSeries[0];
  const heroLast = heroSeries[heroSeries.length - 1];
  const seriesChange = heroFirst ? ((heroLast - heroFirst) / heroFirst) * 100 : null;
  // 1d prefers the backend snapshot-anchored change (same anchor as
  // watchlist/movers); wider windows keep the series-derived change.
  const snapshotChange = !market.window || market.window === "1d" ? (market.changes?.[marketAsset] ?? null) : null;
  // Fallbacks from the movers row when the market endpoint nulls its
  // price/change (movers serve cached DB rows more often than the
  // live-priced market endpoint): spot price any window, 24h change
  // only on the 1d window it describes.
  const heroMover = findMoverRow(movers, marketAsset);
  const heroPrice = market.prices[marketAsset] ?? heroMover?.price ?? null;
  const heroChange =
    snapshotChange ?? seriesChange ?? (chartWindow === "1d" ? (heroMover?.change_24h ?? null) : null);
  const heroChip = WINDOW_CHIP[market.window ?? ""] ?? WINDOW_CHIP[chartWindow];
  const fg = market.fear_greed;

  return (
    <ScreenScroll refreshing={refreshing} onRefresh={refresh} scrollKey="home">
      {error ? <ErrorBox message={error} /> : null}

      {/* Hero strip: identity + tier left, streak right (web parity). */}
      <FadeIn index={0}>
      <View style={[styles.card, { flexDirection: "row", alignItems: "center", gap: 12 }]}>
        <HeroAvatar />
        <View style={{ flex: 1, minWidth: 88 }}>
          <Text style={[styles.body, { fontWeight: "800" }]} numberOfLines={1}>StrideBot</Text>
          <View
            style={{
              alignSelf: "flex-start",
              backgroundColor: tierColor,
              borderRadius: 999,
              paddingHorizontal: 8,
              paddingVertical: 2,
              marginTop: 2,
            }}
          >
            <Text style={{ color: "#0b1016", fontFamily: "Inter", fontWeight: "800", fontSize: 10 }}>{tier.toUpperCase()}</Text>
          </View>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Text style={[styles.body, { fontWeight: "800", fontSize: 17 }]}>{bootstrap.streak.streak}d</Text>
          <Text style={[styles.hint, { textAlign: "right" }]} numberOfLines={1}>
            {windowWidth < 360
              ? `${bootstrap.streak.total} total`
              : `Streak · ${bootstrap.streak.total} total · ${bootstrap.streak.correct} correct`}
          </Text>
        </View>
      </View>
      </FadeIn>

      <FadeIn index={1}>
      <View style={styles.card}>
        <View style={[styles.row, { marginBottom: 8 }]}>
          <Text style={styles.sectionTitle}>Market</Text>
          <Segmented label="Chart window" options={CHART_WINDOWS} value={chartWindow} onChange={setChartWindow} />
        </View>
        <View style={{ marginBottom: 8 }}>
          <Segmented
            stretch
            label="Market asset"
            options={[
              { value: "BTC" as const, label: "BTC" },
              { value: "ETH" as const, label: "ETH" },
            ]}
            value={marketAsset}
            onChange={setMarketAsset}
          />
        </View>
        {/* Sub-panel (web parity): asset identity + price head, chart,
            change foot — surface-2 inset with the brand edge. */}
        <View
          style={{
            backgroundColor: palette.surface2,
            borderLeftWidth: 3,
            borderLeftColor: palette.brand,
            borderRadius: 10,
            padding: 12,
          }}
        >
          <View style={styles.row}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <AssetIcon symbol={marketAsset} assetType="crypto" icon={heroMover?.icon} size={20} />
              <Text style={styles.hint}>{marketAsset}</Text>
            </View>
            <Text style={[styles.body, { fontWeight: "800", fontSize: 17 }]}>
              {fmtMoney(heroPrice)}
            </Text>
          </View>
          <View style={{ marginTop: 8 }}>
            <Sparkline data={heroSeries} height={96} stroke={heroChange != null && heroChange < 0 ? palette.loss : undefined} />
          </View>
          {heroChange != null ? (
            <View style={[styles.row, { marginTop: 6 }]}>
              <Text style={styles.hint}>{heroChip}</Text>
              <ChangeText value={heroChange} />
            </View>
          ) : null}
        </View>
        {fg != null ? (
          <View style={{ gap: 6, marginTop: 12 }}>
            <View style={styles.row}>
              <Text style={styles.hint}>Fear &amp; Greed</Text>
              <Text>
                <Text style={{ color: fgColor(fg), fontWeight: "800" }}>{Math.round(fg)}</Text>{" "}
                <Text style={styles.hint}>{fgLabel(fg)}</Text>
              </Text>
            </View>
            {/* Web parity: continuous red→amber→green gradient bar with a
                round marker centered on the value (translateX(-50%)). */}
            <View style={{ height: 14, justifyContent: "center" }}>
              <View style={{ height: 8, borderRadius: 4, flexDirection: "row", overflow: "hidden" }}>
                {fgGradientColors(24).map((c, i) => (
                  <View key={i} style={{ flex: 1, backgroundColor: c }} />
                ))}
              </View>
              <View
                style={{
                  position: "absolute",
                  left: `${Math.min(100, Math.max(0, fg))}%` as never,
                  top: 0,
                  width: 14,
                  height: 14,
                  borderRadius: 7,
                  backgroundColor: "#ffffff",
                  borderWidth: 2,
                  borderColor: palette.brandDark,
                  transform: [{ translateX: -7 }],
                }}
              />
            </View>
          </View>
        ) : null}
      </View>
      </FadeIn>

      <FadeIn index={2}>
      <View style={styles.card}>
        <View style={styles.row}>
          <Text style={styles.sectionTitle}>Your watchlist</Text>
          <Text style={styles.hint}>{bootstrap.watchlist_count} tracked</Text>
        </View>
        {watchlist.items.length === 0 ? (
          <Text style={styles.hint}>No assets yet — add some from chat (e.g. “watch BTC”) or in Wallet.</Text>
        ) : (
          watchlist.items.slice(0, 5).map((it) => (
            <View key={`${it.symbol}-${it.asset_type ?? ""}`} style={styles.row}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
                <AssetIcon symbol={it.symbol} assetType={it.asset_type} icon={it.icon} size={20} />
                <Text style={[styles.body, { fontWeight: "700" }]} numberOfLines={1}>
                  {displaySymbol(it.symbol, it.asset_type)}
                </Text>
              </View>
              {/* Flex sparkline + aligned columns (Wallet parity): rows
                  without a series keep the same price/change columns. */}
              <View style={{ flex: 1, marginHorizontal: 10, minWidth: 0 }}>
                {it.series && it.series.length >= 2 ? <Sparkline data={it.series} height={26} /> : null}
              </View>
              <Text
                style={[styles.body, { minWidth: 84, textAlign: "right", fontVariant: ["tabular-nums"] }]}
              >
                {fmtMoney(it.price, it.currency ?? "USD")}
              </Text>
              <View style={{ width: 86, alignItems: "flex-end" }}>
                <ChangeText value={it.change_24h} />
              </View>
            </View>
          ))
        )}
        {watchlist.items.length > 5 ? (
          <Text
            accessibilityRole="button"
            onPress={() => setAppScreen("portfolio")}
            style={{ color: palette.brandOnTint, fontWeight: "700" }}
          >
            View all in Wallet ›
          </Text>
        ) : null}
      </View>
      </FadeIn>

      {movers ? (
        <FadeIn index={3}>
          <MoversCard movers={movers} />
        </FadeIn>
      ) : null}
    </ScreenScroll>
  );
}
