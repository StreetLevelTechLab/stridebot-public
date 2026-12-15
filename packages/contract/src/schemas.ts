// Runtime shapes for the Mini App's JSON responses. types.ts stays the
// compile-time contract; these schemas catch a backend shape change at the
// boundary instead of letting it render as `undefined` deep in a screen.
// Objects are passthrough so adding a field on the bot never breaks the app.

import { z } from "zod";

const num = z.number();
const maybeNum = num.nullable();
const maybeStr = z.string().nullable();
const series = z.array(num);

const streak = z.object({ streak: num, total: num, correct: num }).passthrough();

export const bootstrapSchema = z
  .object({
    ok: z.boolean(),
    user_id: num,
    tier: z.string(),
    streak,
    watchlist_count: num,
    today_prediction: z.unknown().optional(),
    theme: z.enum(["system", "dark", "light"]).optional(),
  })
  .passthrough();

const prediction = z.object({ direction: z.string(), target_price: num }).passthrough();

export const predictionsSchema = z
  .object({
    ok: z.boolean(),
    date: z.string(),
    // False until the daily channel post ships its reference price.
    posted: z.boolean(),
    distribution: z.record(z.string(), num),
    user_prediction: prediction.nullable(),
    ranges: z
      .object({
        labels: z.array(z.string()),
        reference_price: num,
        volatility: num,
        symbol: z.string().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

export const leaderboardSchema = z
  .object({
    ok: z.boolean(),
    entries: z.array(
      z
        .object({
          rank: num.optional(),
          user_id: num.optional(),
          username: z.string().optional(),
          first_name: z.string().optional(),
          streak: num.optional(),
          correct: num.optional(),
          total: num.optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

const holding = z
  .object({
    symbol: z.string(),
    amount: num,
    asset_type: z.string().optional(),
    currency: z.string().optional(),
    avg_entry_price: maybeNum.optional(),
    price: maybeNum.optional(),
    change_24h: maybeNum.optional(),
    value: maybeNum.optional(),
    unrealized_pnl: maybeNum.optional(),
    realised_pnl: num.optional(),
    cost_basis_usd: maybeNum.optional(),
    icon: maybeStr.optional(),
    notes: maybeStr.optional(),
    series: series.optional(),
    acquired_at: maybeStr.optional(),
    created_at: maybeStr.optional(),
  })
  .passthrough();

const transaction = z
  .object({
    symbol: z.string(),
    action: z.string(),
    amount: num,
    price_at_transaction: maybeNum.optional(),
    created_at: maybeStr.optional(),
  })
  .passthrough();

export const portfolioSchema = z
  .object({
    ok: z.boolean(),
    holdings: z.array(holding),
    transactions: z.array(transaction).optional(),
    summary: z
      .object({
        total_value: maybeNum.optional(),
        total_cost: maybeNum.optional(),
        total_pnl: maybeNum.optional(),
        currency: z.string().optional(),
      })
      .passthrough()
      .optional(),
    goal: z
      .object({
        target_usd: num,
        target_date: maybeStr.optional(),
        created_at: maybeStr.optional(),
        updated_at: maybeStr.optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    snapshots: z.array(z.object({ snapshot_date: z.string(), total_value_usd: num }).passthrough()).optional(),
    pace: z
      .object({
        progress_pct: num,
        remaining_usd: maybeNum.optional(),
        daily_change_usd: maybeNum.optional(),
        days_to_goal: maybeNum.optional(),
        deadline: maybeStr.optional(),
        days_left: maybeNum.optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const watchItem = z
  .object({
    symbol: z.string(),
    asset_type: z.string().optional(),
    icon: maybeStr.optional(),
    currency: z.string().optional(),
    added_at: maybeStr.optional(),
    price: maybeNum.optional(),
    change_24h: maybeNum.optional(),
    series: series.optional(),
  })
  .passthrough();

export const watchlistSchema = z
  .object({ ok: z.boolean(), items: z.array(watchItem) })
  .passthrough();

export const settingsSchema = z
  .object({
    ok: z.boolean(),
    timezone: z.string(),
    brief: z.record(z.string(), z.unknown()).nullable(),
    currency: z.string().optional(),
    theme: z.enum(["system", "dark", "light"]).optional(),
    memory_enabled: z.boolean().optional(),
  })
  .passthrough();

export const marketSchema = z
  .object({
    ok: z.boolean(),
    prices: z.record(z.string(), maybeNum),
    // Snapshot-anchored (00:00 UTC open) daily change per symbol — the same
    // anchor the watchlist/movers cards use via _price_with_change.
    changes: z.record(z.string(), maybeNum).optional(),
    fear_greed: maybeNum,
    series: z.record(z.string(), series).optional(),
    window: z.string().optional(),
  })
  .passthrough();

const mover = z
  .object({
    symbol: z.string(),
    name: z.string().optional(),
    price: maybeNum.optional(),
    change_24h: maybeNum.optional(),
    market_cap: maybeNum.optional(),
    icon: maybeStr.optional(),
    currency: z.string().optional(),
  })
  .passthrough();

export const moversSchema = z
  .object({
    ok: z.boolean(),
    crypto_mcap: z.array(mover),
    crypto_gainers: z.array(mover),
    stocks_mcap: z.array(mover),
    stocks_movers: z.array(mover),
  })
  .passthrough();

export const insightsSchema = z
  .object({
    ok: z.boolean(),
    items: z.array(
      z
        .object({
          title: z.string(),
          // Feeds legitimately omit metadata; the screen already renders
          // these as absent. Only the title is structural.
          summary: z.string().nullable().optional(),
          url: z.string().nullable().optional(),
          source: z.string().optional(),
          sentiment: z.string().optional(),
          category: z.string().optional(),
          published: z.string().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export const inboxMessageSchema = z
  .object({
    id: num,
    kind: z.string(),
    title: z.string(),
    body: z.string(),
    route: z.string().nullable(),
    read: z.boolean(),
    created_at: z.string().nullable(),
  })
  .passthrough();

export const inboxSchema = z
  .object({
    ok: z.boolean(),
    unread_count: num,
    messages: z.array(inboxMessageSchema),
  })
  .passthrough();

/** Endpoint path (query stripped) → schema. Only GET responses are guarded. */
export const RESPONSE_SCHEMAS: Record<string, z.ZodType> = {
  "/api/miniapp/bootstrap": bootstrapSchema,
  "/api/miniapp/predictions": predictionsSchema,
  "/api/miniapp/leaderboard": leaderboardSchema,
  "/api/miniapp/portfolio": portfolioSchema,
  "/api/miniapp/watchlist": watchlistSchema,
  "/api/miniapp/settings": settingsSchema,
  "/api/miniapp/market": marketSchema,
  "/api/miniapp/movers": moversSchema,
  "/api/miniapp/insights": insightsSchema,
  "/api/miniapp/inbox": inboxSchema,
};
