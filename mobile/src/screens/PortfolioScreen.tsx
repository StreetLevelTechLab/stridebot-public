import { Ionicons } from "@expo/vector-icons";
import { ApiError, friendlyErrorMessage } from "@stridebot/contract/api";
import type { PortfolioResponse, WatchlistResponse } from "@stridebot/contract/types";
import { FlashList, type FlashListRef, type ListRenderItem } from "@shopify/flash-list";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { api } from "../api";
import { AssetIcon } from "../AssetIcon";
import {
  ChangeText,
  ErrorBox,
  FadeIn,
  Field,
  GhostButton,
  LoadingView,
  NoticeBanner,
  PrimaryButton,
  ScreenScroll,
  Segmented,
  useStyles,
} from "../components";
import { clampPct, displaySymbol, fmtMoney, fmtNum, sortHoldings } from "../format";
import { useRefreshable } from "../hooks";
import { Sparkline } from "../Sparkline";
import { useShell } from "../store";

function fmtDate(v?: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function Pnl({ value, currency }: { value?: number | null; currency?: string }) {
  const { palette } = useShell();
  if (value == null) return <Text style={{ color: palette.hint, fontFamily: "Inter", fontSize: 14 }}>—</Text>;
  return (
    <Text style={{ color: value >= 0 ? palette.gain : palette.loss, fontFamily: "Inter", fontWeight: "700", fontSize: 14 }}>
      {value >= 0 ? "+" : ""}
      {fmtMoney(value, currency)}
    </Text>
  );
}

/** Label/value row inside an expanded holding/watchlist detail. */
function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.hint}>{label}</Text>
      {children}
    </View>
  );
}

/**
 * Shared holding/watchlist summary row content (web .watchlist-row
 * parity): identity, flex sparkline, right-aligned price column,
 * fixed right change column. Callers wrap it in their Pressable.
 */
function AssetSummaryRow({
  symbol,
  assetType,
  icon,
  series,
  sparkHeight,
  price,
  priceCurrency,
  change,
}: {
  symbol: string;
  assetType?: string;
  icon?: string | null;
  series?: number[];
  sparkHeight: number;
  price?: number | null;
  priceCurrency?: string;
  change?: number | null;
}) {
  const styles = useStyles();
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
        <AssetIcon symbol={symbol} assetType={assetType} icon={icon} size={22} />
        <Text style={[styles.body, { fontWeight: "800" }]} numberOfLines={1}>
          {displaySymbol(symbol, assetType)}
        </Text>
      </View>
      <View style={{ flex: 1, marginHorizontal: 10, minWidth: 0 }}>
        {series && series.length >= 2 ? <Sparkline data={series} height={sparkHeight} /> : null}
      </View>
      <Text style={[styles.body, { minWidth: 84, textAlign: "right", fontVariant: ["tabular-nums"] }]}>
        {fmtMoney(price, priceCurrency ?? "USD")}
      </Text>
      <View style={{ width: 86, alignItems: "flex-end" }}>
        <ChangeText value={change} />
      </View>
    </>
  );
}

type WalletTab = "portfolio" | "watchlist";
type SortBy = "value" | "change";

interface WalletData {
  locked: boolean;
  portfolio: PortfolioResponse | null;
  watchlist: WatchlistResponse;
}

async function loadWallet(): Promise<WalletData> {
  // Independent reads (web parity): a watchlist blip must not blank
  // the whole Wallet, and a premium 403 is a locked state, not error.
  const watchlistP = api<WatchlistResponse>("/api/miniapp/watchlist").catch(() => ({
    ok: true,
    items: [],
  }) as WatchlistResponse);
  let portfolio: PortfolioResponse | null = null;
  let locked = false;
  try {
    portfolio = await api<PortfolioResponse>("/api/miniapp/portfolio");
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) locked = true;
    else throw e;
  }
  const watchlist = await watchlistP;
  return { locked, portfolio, watchlist };
}

type Holding = PortfolioResponse["holdings"][number];
type WatchItem = WatchlistResponse["items"][number];

/**
 * Virtualized wallet list (Tier 2): FlashList with the ScreenScroll
 * look — 16px padding, 14px gaps via separator + header/footer
 * wrappers, same pull-to-refresh and "portfolio" scroll-offset
 * restore. Rows render without FadeIn: cells recycle while
 * scrolling, and a mount animation keyed per symbol would replay
 * mid-scroll.
 */
function VirtualList<T>({
  data,
  keyExtractor,
  getItemType,
  refreshing,
  onRefresh,
  header,
  footer,
  renderItem,
}: {
  data: T[];
  keyExtractor: (item: T) => string;
  getItemType: (item: T) => string;
  refreshing?: boolean;
  onRefresh?: () => void;
  header: React.ReactNode;
  footer?: React.ReactNode;
  renderItem: ListRenderItem<T>;
}) {
  const { scrollOffset, saveScrollOffset } = useShell();
  const listRef = useRef<FlashListRef<T>>(null);
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const y = scrollOffset("portfolio");
    if (y <= 0) return;
    const timer = setTimeout(() => listRef.current?.scrollToOffset({ offset: y, animated: false }), 50);
    return () => clearTimeout(timer);
  }, [scrollOffset]);
  return (
    <FlashList
      ref={listRef}
      data={data}
      renderItem={renderItem}
      keyExtractor={keyExtractor}
      getItemType={getItemType}
      contentContainerStyle={{ padding: 16 }}
      keyboardShouldPersistTaps="handled"
      onScroll={(e) => saveScrollOffset("portfolio", e.nativeEvent.contentOffset.y)}
      scrollEventThrottle={120}
      refreshing={refreshing}
      onRefresh={onRefresh}
      ListHeaderComponent={<View style={{ gap: 14, marginBottom: 14 }}>{header}</View>}
      ListFooterComponent={
        footer ? (
          <View style={{ gap: 14, marginTop: data.length > 0 ? 14 : 0 }}>{footer}</View>
        ) : null
      }
      ItemSeparatorComponent={() => <View style={{ height: 14 }} />}
    />
  );
}

export function PortfolioScreen() {
  const styles = useStyles();
  const { palette } = useShell();
  const { data, error, loading, refreshing, refresh } = useRefreshable(loadWallet);
  const [tab, setTab] = useState<WalletTab>("portfolio");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add-holding form
  const [showAdd, setShowAdd] = useState(false);
  const [symbol, setSymbol] = useState("");
  const [amount, setAmount] = useState("");
  const [assetType, setAssetType] = useState<"crypto" | "stock">("crypto");
  const [entryPrice, setEntryPrice] = useState("");
  const [notes, setNotes] = useState("");

  // Add-watchlist form
  const [showWatchAdd, setShowWatchAdd] = useState(false);
  const [watchQuery, setWatchQuery] = useState("");
  const [watchType, setWatchType] = useState<"auto" | "crypto" | "stock">("auto");

  const [sortBy, setSortBy] = useState<SortBy>("value");
  const [openHolding, setOpenHolding] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [confirmRemoveWatch, setConfirmRemoveWatch] = useState<string | null>(null);
  const [openWatch, setOpenWatch] = useState<string | null>(null);
  const [openTxns, setOpenTxns] = useState(false);

  async function act(fn: () => Promise<string>, after?: () => Promise<void>) {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const msg = await fn();
      if (after) {
        try {
          await after();
          setNotice(msg);
        } catch {
          // The write succeeded — never report it failed because the
          // follow-up read blipped (web parity).
          setNotice(`${msg} (refresh failed — pull to retry)`);
        }
      } else {
        setNotice(msg);
      }
    } catch (e) {
      setActionError(e instanceof Error ? friendlyErrorMessage(e) : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <LoadingView label="Loading wallet…" />;

  const portfolio = data?.portfolio ?? null;
  const watchlist = data?.watchlist ?? { ok: true, items: [] };
  const holdings = portfolio?.holdings ?? [];
  const sortedHoldings = sortHoldings(holdings, sortBy);

  const headerTop = (
    <>
      <Text style={styles.title}>Wallet</Text>
      {error ? <ErrorBox message={error} /> : null}
      {actionError ? <ErrorBox message={actionError} /> : null}
      {notice ? (
        <NoticeBanner message={notice} />
      ) : null}

      <Segmented
        stretch
        label="Wallet section"
        options={[
          { value: "portfolio" as WalletTab, label: "Portfolio" },
          { value: "watchlist" as WalletTab, label: "Watchlist" },
        ]}
        value={tab}
        onChange={(t) => {
          setTab(t);
          setActionError(null);
        }}
      />
    </>
  );

  if (tab === "portfolio") {
    if (data?.locked || !portfolio) {
      return (
        <ScreenScroll refreshing={refreshing} onRefresh={refresh} scrollKey="portfolio">
        {headerTop}
          <View style={styles.card}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 16,
                  backgroundColor: palette.surface2,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Ionicons name="diamond-outline" size={17} color={palette.premiumGold} />
              </View>
              <Text style={[styles.sectionTitle, { marginTop: 0 }]}>Portfolio</Text>
            </View>
            <Text style={styles.hint}>
              Premium feature. Upgrade in the bot to track holdings, P&amp;L and transactions.
            </Text>
          </View>
        </ScreenScroll>
      );
    }
    // portfolio is non-null here (the locked case returned above).
    return (
      <VirtualList<Holding>
        data={sortedHoldings}
        keyExtractor={(h) => `${h.symbol}-${h.asset_type ?? ""}`}
        getItemType={() => "holding"}
        refreshing={refreshing}
        onRefresh={refresh}
        header={
          <>
            {headerTop}
            <GhostButton
              label={showAdd ? "× Close" : "+ Add holding"}
              disabled={busy}
              onPress={() => {
                setShowAdd((v) => !v);
                setActionError(null);
              }}
            />
            {showAdd ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>New holding</Text>
                <Field label="Symbol" value={symbol} onChangeText={setSymbol} placeholder="BTC or AAPL" autoCapitalize="characters" autoCorrect={false} />
                <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.5" />
                <Segmented
                  stretch
                  label="Asset type"
                  options={[
                    { value: "crypto" as const, label: "Crypto" },
                    { value: "stock" as const, label: "Stock" },
                  ]}
                  value={assetType}
                  onChange={setAssetType}
                />
                <Field label="Entry price (optional)" value={entryPrice} onChangeText={setEntryPrice} keyboardType="decimal-pad" placeholder="60000" />
                <Field label="Notes (optional)" value={notes} onChangeText={setNotes} placeholder="Long-term hold" />
                <PrimaryButton
                  label={busy ? "Saving…" : "Add holding"}
                  disabled={busy || !symbol.trim() || !amount}
                  onPress={() =>
                    void act(
                      async () => {
                        const body: Record<string, unknown> = {
                          symbol: symbol.trim(),
                          amount: Number(amount),
                          asset_type: assetType,
                        };
                        if (entryPrice.trim()) body.entry_price = entryPrice.trim();
                        if (notes.trim()) body.notes = notes.trim();
                        await api("/api/miniapp/portfolio/add", { method: "POST", body: JSON.stringify(body) });
                        return "Holding saved.";
                      },
                      async () => {
                        setSymbol("");
                        setAmount("");
                        setEntryPrice("");
                        setNotes("");
                        setShowAdd(false);
                        await refresh();
                      },
                    )
                  }
                />
              </View>
            ) : null}

            <FadeIn index={0}>
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Summary</Text>
              <View style={styles.row}>
                <Text style={styles.hint}>Value</Text>
                <Text style={[styles.body, { fontWeight: "800" }]}>
                  {fmtMoney(portfolio.summary?.total_value, portfolio.summary?.currency ?? "USD")}
                </Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.hint}>Cost</Text>
                <Text style={styles.body}>{fmtMoney(portfolio.summary?.total_cost, portfolio.summary?.currency ?? "USD")}</Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.hint}>Unrealized P&amp;L</Text>
                <Pnl value={portfolio.summary?.total_pnl} currency={portfolio.summary?.currency} />
              </View>
            </View>
            </FadeIn>

            {holdings.length === 0 ? (
              <FadeIn index={1}>
              <View style={styles.card}>
                <Text style={styles.hint}>No holdings yet.</Text>
              </View>
              </FadeIn>
            ) : null}
            {holdings.length > 1 ? (
              <View style={[styles.row, { justifyContent: "flex-end" }]}>
                <Text style={styles.hint}>Sort</Text>
                <Segmented
                  label="Sort holdings"
                  options={[
                    { value: "value" as SortBy, label: "Value" },
                    { value: "change" as SortBy, label: "24h change" },
                  ]}
                  value={sortBy}
                  onChange={setSortBy}
                />
              </View>
            ) : null}

          </>
        }
        renderItem={({ item: h }) => {
          const isOpen = openHolding === h.symbol;
          const display = displaySymbol(h.symbol, h.asset_type);
          return (
            <View style={styles.card}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${display} details`}
                    accessibilityState={{ expanded: isOpen }}
                    onPress={() => setOpenHolding(isOpen ? null : h.symbol)}
                    style={({ pressed }) => [styles.row, pressed ? { opacity: 0.8 } : null]}
                  >
                    <AssetSummaryRow
                      symbol={h.symbol}
                      assetType={h.asset_type}
                      icon={h.icon}
                      series={h.series}
                      sparkHeight={28}
                      price={h.price}
                      priceCurrency={h.currency}
                      change={h.change_24h}
                    />
                  </Pressable>
                  {isOpen ? (
                    <View style={{ gap: 6, marginTop: 8 }}>
                      <DetailRow label="Amount"><Text style={styles.body}>{fmtNum(h.amount)}</Text></DetailRow>
                      <DetailRow label="Avg entry"><Text style={styles.body}>{fmtMoney(h.avg_entry_price, h.currency ?? "USD")}</Text></DetailRow>
                      <DetailRow label="Value"><Text style={styles.body}>{fmtMoney(h.value, h.currency ?? "USD")}</Text></DetailRow>
                      <DetailRow label="P&L"><Pnl value={h.unrealized_pnl} currency={h.currency ?? "USD"} /></DetailRow>
                      <DetailRow label="Added"><Text style={styles.body}>{fmtDate(h.created_at ?? h.acquired_at)}</Text></DetailRow>
                      {h.notes ? <Text style={styles.hint}>Notes: {h.notes}</Text> : null}
                      {confirmRemove === h.symbol ? (
                        <View style={{ gap: 8 }}>
                          <Text style={styles.hint}>Remove {display}?</Text>
                          <View style={[styles.row, { justifyContent: "flex-end" }]}>
                          <GhostButton
                            danger
                            label="Confirm"
                            disabled={busy}
                            onPress={() =>
                              void act(
                                async () => {
                                  await api("/api/miniapp/portfolio/remove", {
                                    method: "POST",
                                    body: JSON.stringify({ symbol: h.symbol }),
                                  });
                                  return "Removed.";
                                },
                                async () => {
                                  setConfirmRemove(null);
                                  setOpenHolding(null);
                                  await refresh();
                                },
                              )
                            }
                          />
                          <GhostButton label="Cancel" disabled={busy} onPress={() => setConfirmRemove(null)} />
                          </View>
                        </View>
                      ) : (
                        <View style={[styles.row, { justifyContent: "flex-end" }]}>
                          <GhostButton label="Remove" disabled={busy} onPress={() => setConfirmRemove(h.symbol)} />
                        </View>
                      )}
                    </View>
                  ) : null}
            </View>
          );
        }}
        footer={
          <>
            {portfolio.transactions && portfolio.transactions.length > 0 ? (
              <FadeIn index={2}>
              <View style={styles.card}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Recent transactions"
                  accessibilityState={{ expanded: openTxns }}
                  onPress={() => setOpenTxns((v) => !v)}
                  style={({ pressed }) => [styles.row, pressed ? { opacity: 0.8 } : null]}
                >
                  <Text style={[styles.body, { fontWeight: "800", flex: 1 }]}>Recent transactions</Text>
                  <Text style={styles.hint}>{portfolio.transactions.length}</Text>
                  <Ionicons name={openTxns ? "chevron-down" : "chevron-forward"} size={15} color={palette.hint} />
                </Pressable>
                {openTxns
                  ? portfolio.transactions.slice(0, 10).map((t, i) => (
                      <View key={i} style={styles.row}>
                        <Text style={styles.body}>
                          {t.action?.toUpperCase()} {displaySymbol(t.symbol, t.asset_type)}
                        </Text>
                        <Text style={styles.hint}>
                          {fmtNum(t.amount)} @ {fmtMoney(t.price_at_transaction, t.currency ?? "USD")}
                        </Text>
                      </View>
                    ))
                  : null}
              </View>
              </FadeIn>
            ) : null}

            {portfolio.goal ? (
              <FadeIn index={2}>
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Goal</Text>
                <View style={styles.row}><Text style={styles.hint}>Target</Text><Text style={[styles.body, { fontWeight: "800" }]}>{fmtMoney(portfolio.goal.target_usd)}</Text></View>
                <View style={styles.row}><Text style={styles.hint}>Progress</Text><Text style={[styles.body, { fontWeight: "800" }]}>{portfolio.pace?.progress_pct ?? 0}%</Text></View>
                <View style={{ height: 10, borderRadius: 5, backgroundColor: palette.surface2, overflow: "hidden" }}>
                  <View style={{ width: `${clampPct(portfolio.pace?.progress_pct)}%` as never, height: 10, backgroundColor: palette.brand }} />
                </View>
                {portfolio.pace?.remaining_usd != null && portfolio.pace.remaining_usd > 0 ? (
                  <View style={styles.row}><Text style={styles.hint}>Remaining</Text><Text style={styles.body}>{fmtMoney(portfolio.pace.remaining_usd)}</Text></View>
                ) : null}
                {(portfolio.snapshots?.length ?? 0) >= 2 ? (
                  <View style={{ gap: 4 }}>
                    <Sparkline data={(portfolio.snapshots ?? []).map((s) => s.total_value_usd)} target={portfolio.goal.target_usd} height={48} />
                    <Text style={styles.hint}>Snapshot pace · dashed line = goal</Text>
                  </View>
                ) : (
                  <Text style={styles.hint}>Not enough snapshot history to chart a pace yet.</Text>
                )}
                {portfolio.pace?.daily_change_usd != null && portfolio.pace.daily_change_usd > 0 ? (
                  <View style={styles.row}><Text style={styles.hint}>Recent pace</Text><Text style={styles.body}>{fmtMoney(portfolio.pace.daily_change_usd)}/day</Text></View>
                ) : null}
                {portfolio.pace?.days_to_goal != null && portfolio.pace.days_to_goal > 0 ? (
                  <View style={styles.row}><Text style={styles.hint}>ETA</Text><Text style={styles.body}>~{portfolio.pace.days_to_goal} days</Text></View>
                ) : null}
                {portfolio.pace?.remaining_usd === 0 ? (
                  <View style={styles.row}><Text style={styles.hint}>Status</Text><Text style={styles.body}>Target reached</Text></View>
                ) : null}
                {portfolio.pace?.deadline ? (
                  <View style={styles.row}>
                    <Text style={styles.hint}>Deadline</Text>
                    <Text style={styles.body}>
                      {String(portfolio.pace.deadline).slice(0, 10)}
                      {portfolio.pace.days_left != null ? ` (${portfolio.pace.days_left}d left)` : ""}
                    </Text>
                  </View>
                ) : null}
                <Text style={styles.hint}>Manage with /portfolio goal in the bot.</Text>
              </View>
              </FadeIn>
            ) : null}
          </>
        }
      />
    );
  }

  // Watchlist tab: same virtualization as holdings.
  return (
    <VirtualList<WatchItem>
      data={watchlist.items}
      keyExtractor={(it) => `${it.symbol}-${it.asset_type ?? ""}`}
      getItemType={() => "watch"}
      refreshing={refreshing}
      onRefresh={refresh}
      header={
        <>
          {headerTop}
          <GhostButton
            label={showWatchAdd ? "× Close" : "+ Add asset"}
            disabled={busy}
            onPress={() => {
              setShowWatchAdd((v) => !v);
              setActionError(null);
            }}
          />
          {showWatchAdd ? (
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>New watchlist item</Text>
              <Field label="Ticker, coin or company" value={watchQuery} onChangeText={setWatchQuery} placeholder="BTC or Dangote Cement" autoCapitalize="characters" autoCorrect={false} />
              <Segmented
                stretch
                label="Asset type"
                options={[
                  { value: "auto" as const, label: "Auto" },
                  { value: "crypto" as const, label: "Crypto" },
                  { value: "stock" as const, label: "Stock" },
                ]}
                value={watchType}
                onChange={setWatchType}
              />
              <PrimaryButton
                label={busy ? "Saving…" : "Add to watchlist"}
                disabled={busy || !watchQuery.trim()}
                onPress={() =>
                  void act(
                    async () => {
                      const body: Record<string, unknown> = { symbol: watchQuery.trim() };
                      if (watchType !== "auto") body.asset_type = watchType;
                      const result = await api<{ already_added?: boolean; symbol?: string; asset_type?: string }>(
                        "/api/miniapp/watchlist/add",
                        { method: "POST", body: JSON.stringify(body) },
                      );
                      return result.already_added
                        ? `${displaySymbol(result.symbol ?? watchQuery, result.asset_type)} is already on your watchlist`
                        : "Added to watchlist.";
                    },
                    async () => {
                      setWatchQuery("");
                      setWatchType("auto");
                      setShowWatchAdd(false);
                      await refresh();
                    },
                  )
                }
              />
            </View>
          ) : null}

          {watchlist.items.length === 0 ? (
            <FadeIn index={0}>
            <View style={styles.card}>
              <Text style={styles.hint}>Watchlist is empty. Use Add asset above, from chat, or /watch in the bot.</Text>
            </View>
            </FadeIn>
          ) : null}
        </>
      }
      renderItem={({ item: it }) => {
        const display = displaySymbol(it.symbol, it.asset_type);
        const isOpen = openWatch === it.symbol;
        return (
          <View style={styles.card}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${display} details`}
                    accessibilityState={{ expanded: isOpen }}
                    onPress={() => setOpenWatch(isOpen ? null : it.symbol)}
                    style={({ pressed }) => [styles.row, pressed ? { opacity: 0.8 } : null]}
                  >
                    <AssetSummaryRow
                      symbol={it.symbol}
                      assetType={it.asset_type}
                      icon={it.icon}
                      series={it.series}
                      sparkHeight={26}
                      price={it.price}
                      priceCurrency={it.currency}
                      change={it.change_24h}
                    />
                  </Pressable>
                  {isOpen ? (
                    <View style={{ gap: 6, marginTop: 8 }}>
                      <DetailRow label="Added"><Text style={styles.body}>{fmtDate(it.added_at)}</Text></DetailRow>
                      <DetailRow label="Type"><Text style={styles.body}>{it.asset_type || "—"}</Text></DetailRow>
                      <DetailRow label="Price"><Text style={styles.body}>{fmtMoney(it.price, it.currency ?? "USD")}</Text></DetailRow>
                      <DetailRow label="24h"><ChangeText value={it.change_24h} /></DetailRow>
                      {confirmRemoveWatch === it.symbol ? (
                        <View style={{ gap: 8 }}>
                          <Text style={styles.hint}>Remove {display}?</Text>
                          <View style={[styles.row, { justifyContent: "flex-end" }]}>
                            <GhostButton
                              danger
                              label="Confirm remove"
                              disabled={busy}
                              onPress={() =>
                                void act(
                                  async () => {
                                    await api("/api/miniapp/watchlist/remove", {
                                      method: "POST",
                                      body: JSON.stringify({ symbol: it.symbol }),
                                    });
                                    return "Removed.";
                                  },
                                  async () => {
                                    setConfirmRemoveWatch(null);
                                    setOpenWatch(null);
                                    await refresh();
                                  },
                                )
                              }
                            />
                            <GhostButton label="Cancel" disabled={busy} onPress={() => setConfirmRemoveWatch(null)} />
                          </View>
                        </View>
                      ) : (
                        <View style={[styles.row, { justifyContent: "flex-end" }]}>
                          <GhostButton label="Remove" disabled={busy} onPress={() => setConfirmRemoveWatch(it.symbol)} />
                        </View>
                      )}
                    </View>
                  ) : null}
          </View>
        );
      }}
    />
  );
}
