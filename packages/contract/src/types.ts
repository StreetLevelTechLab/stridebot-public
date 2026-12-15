// Shared API types for the StrideBot Mini App. Hand-written; codegen gate can
// replace these if the contract grows (see docs/specs/miniapp-architecture.md).

import type { ChatBlock } from "./chat";
import type { ThemeChoice } from "./theme";

export interface ApiUser {
  id: number;
  first_name: string;
  username?: string;
}

/** Own Telegram profile photo as a data URL; null for app-only accounts
 *  (and whenever Telegram has no photo / the fetch degrades). */
export interface UserAvatarResponse {
  ok: boolean;
  avatar_data_url: string | null;
}

export interface BootstrapResponse {
  ok: boolean;
  user_id: number;
  tier: "free" | "premium" | "admin" | "scheduler";
  streak: { streak: number; total: number; correct: number };
  watchlist_count: number;
  today_prediction: unknown;
  /** Persisted UI theme choice (ui_theme preference). */
  theme?: ThemeChoice;
}

export interface PredictionDistribution {
  up?: number;
  down?: number;
  [key: string]: number | undefined;
}

export interface PredictionsResponse {
  ok: boolean;
  date: string;
  /** False until the daily channel post ships its reference price. */
  posted: boolean;
  distribution: PredictionDistribution;
  user_prediction: { direction: string; target_price: number } | null;
  ranges?: {
    labels: string[];
    reference_price: number;
    volatility: number;
    symbol?: string;
  } | null;
}

export interface LeaderboardEntry {
  rank?: number;
  user_id?: number;
  username?: string;
  first_name?: string;
  streak?: number;
  correct?: number;
  total?: number;
}

export interface LeaderboardResponse {
  ok: boolean;
  entries: LeaderboardEntry[];
}

export interface Holding {
  symbol: string;
  amount: number;
  /** Quote currency of the native prices in this row ("USD" | "NGN"). */
  currency?: string;
  avg_entry_price?: number | null;
  realised_pnl?: number;
  asset_type?: string;
  /** Provider logo URL (CoinGecko image for crypto); null when unavailable. */
  icon?: string | null;
  cost_basis_usd?: number | null;
  acquired_at?: string | null;
  created_at?: string | null;
  notes?: string | null;
  price?: number | null;
  change_24h?: number | null;
  /** Native value (price × amount) in the row's quote currency. */
  value?: number | null;
  /** Native PnL ((price − entry) × amount) in the row's quote currency. */
  unrealized_pnl?: number | null;
  /** 24h sparkline series (crypto rows only). */
  series?: number[];
}

export interface PortfolioTransaction {
  symbol: string;
  asset_type?: string;
  currency?: string;
  action: string;
  amount: number;
  price_at_transaction?: number | null;
  total_value?: number | null;
  entry_price?: number | null;
  created_at?: string | null;
}

export interface PortfolioGoal {
  target_usd: number;
  target_date?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface PortfolioSnapshot {
  snapshot_date: string;
  total_value_usd: number;
}

export interface PortfolioPace {
  progress_pct: number;
  remaining_usd?: number | null;
  daily_change_usd?: number | null;
  days_to_goal?: number | null;
  deadline?: string | null;
  days_left?: number | null;
}

export interface PortfolioResponse {
  ok: boolean;
  holdings: Holding[];
  transactions?: PortfolioTransaction[];
  /**
   * Summary totals converted into the user's display currency (`currency`,
   * USD when no live FX rate); goal/pace fields remain USD (target_usd).
   */
  summary?: {
    total_value?: number | null;
    total_cost?: number | null;
    total_pnl?: number | null;
    currency?: string;
  };
  /** Present only for premium users with an active goal. */
  goal?: PortfolioGoal | null;
  snapshots?: PortfolioSnapshot[];
  /** Pace is null when there is no goal; ETA fields are null with <2 snapshots. */
  pace?: PortfolioPace | null;
}

export interface WatchlistItem {
  symbol: string;
  asset_type?: string;
  /** Provider logo URL (CoinGecko image for crypto); null when unavailable. */
  icon?: string | null;
  currency?: string;
  added_at?: string | null;
  price?: number | null;
  change_24h?: number | null;
  /** 24h sparkline series (crypto rows only). */
  series?: number[];
}

export interface WatchlistResponse {
  ok: boolean;
  items: WatchlistItem[];
}

export interface BriefPrefs {
  show_market_snapshot?: boolean;
  show_signal_of_day?: boolean;
  show_watchlist?: boolean;
  show_risk_today?: boolean;
  section_order?: string[];
  briefing_time?: number | null;
}

export interface SettingsResponse {
  ok: boolean;
  timezone: string;
  brief: BriefPrefs | null;
  currency?: string;
  portfolio_alerts?: boolean;
  weekly_report?: boolean;
  risk_appetite?: string | null;
  notification_level?: string | null;
  /** Proactive-notification delivery surface; absent on old backends = "both". */
  notification_channel?: "app" | "telegram" | "both" | null;
  market?: string;
  price_alerts?: boolean;
  intel_digests?: boolean;
  communication_style?: string | null;
  theme?: "system" | "dark" | "light";
  memory_enabled?: boolean;
}

export interface MarketResponse {
  ok: boolean;
  prices: Record<string, number | null>;
  /** Snapshot-anchored (00:00 UTC open) daily change per symbol. */
  changes?: Record<string, number | null>;
  fear_greed: number | null;
  series?: Record<string, number[]>;
  /** Chart window the series covers: "1d" | "7d" | "30d". */
  window?: string;
}

/** One row of a top-movers page. */
export interface MoverRow {
  symbol: string;
  name?: string;
  price?: number | null;
  change_24h?: number | null;
  market_cap?: number | null;
  icon?: string | null;
  currency?: string;
}

export interface MoversResponse {
  ok: boolean;
  crypto_mcap: MoverRow[];
  crypto_gainers: MoverRow[];
  stocks_mcap: MoverRow[];
  stocks_movers: MoverRow[];
}

export interface InsightItem {
  title: string;
  summary: string;
  url: string;
  source: string;
  sentiment: string;
  category: string;
  published: string;
}

export interface InsightsResponse {
  ok: boolean;
  items: InsightItem[];
}

export type InsightsScope = "global" | "for_you";

/** One proactive message persisted for the app inbox (Phase 7). */
export interface InboxMessage {
  id: number;
  kind: string;
  title: string;
  body: string;
  /** stridebot:// route opened on tap; null = stay in inbox. */
  route: string | null;
  read: boolean;
  created_at: string | null;
}

export interface InboxResponse {
  ok: boolean;
  unread_count: number;
  messages: InboxMessage[];
}

/** POST /inbox/pull result: the scheduled delivery inserted into chat
 *  history as an assistant message, ready to append verbatim. */
export interface InboxPullResponse {
  ok: boolean;
  message: {
    /** Stable client key (`inbox-<id>`), unique against live message ids. */
    id: string;
    role: string;
    text: string;
    blocks: ChatBlock[];
  };
}

/** Backend error payload shape (distinct from the ApiError class in ./api). */
export interface ApiErrorBody {
  ok: false;
  error: string;
}
