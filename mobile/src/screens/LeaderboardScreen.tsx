import { friendlyErrorMessage } from "@stridebot/contract/api";
import type { BootstrapResponse, LeaderboardResponse, PredictionsResponse } from "@stridebot/contract/types";
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { api } from "../api";
import { ErrorBox, FadeIn, LoadingView, ScreenScroll, useStyles } from "../components";
import { displaySymbol, leaderDisplayName, rangeArrow } from "../format";
import { useRefreshable } from "../hooks";
import { useShell } from "../store";

/**
 * Boards (web Mini App parity): today's prediction voting card —
 * the same 4 range buttons as the Telegram channel post, against the
 * same posted reference row (GET/POST /predictions) — plus the 7-day
 * leaderboard card and the sparse-board "Your rank" filler. This
 * card lives in App mode only; chat carries no prediction surface.
 */
export function LeaderboardScreen() {
  const styles = useStyles();
  const { palette } = useShell();
  const [submitting, setSubmitting] = useState(false);
  const [voteError, setVoteError] = useState<string | null>(null);
  const { data, error, loading, refreshing, refresh } = useRefreshable(async () => {
    const [board, boot, preds] = await Promise.all([
      api<LeaderboardResponse>("/api/miniapp/leaderboard"),
      api<BootstrapResponse>("/api/miniapp/bootstrap").catch(() => null),
      api<PredictionsResponse>("/api/miniapp/predictions"),
    ]);
    return { board, me: boot?.user_id ?? null, preds };
  });

  if (loading && !data) return <LoadingView label="Loading leaderboard…" />;
  if (!data) return <ScreenScroll scrollKey="leaderboard"><ErrorBox message={error ?? "Couldn't load leaderboard."} /></ScreenScroll>;

  const { board, me, preds } = data;
  const userPred = preds.user_prediction;
  const selfIdx = me != null ? board.entries.findIndex((e) => e.user_id === me) : -1;
  const selfRank = selfIdx >= 0 ? (board.entries[selfIdx].rank ?? selfIdx + 1) : null;

  async function submitRange(range: number) {
    setSubmitting(true);
    setVoteError(null);
    try {
      await api("/api/miniapp/predictions", { method: "POST", body: JSON.stringify({ range }) });
      await refresh();
    } catch (e) {
      setVoteError(e instanceof Error ? friendlyErrorMessage(e) : "Couldn't record your prediction.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ScreenScroll refreshing={refreshing} onRefresh={refresh} scrollKey="leaderboard">
      <Text style={styles.title}>Boards</Text>
      {error ? <ErrorBox message={error} /> : null}
      {voteError ? <ErrorBox message={voteError} /> : null}

      <FadeIn index={0}>
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Today&apos;s prediction</Text>
        {!preds.posted ? (
          <Text style={styles.hint}>
            Today&apos;s prediction hasn&apos;t been posted to the channel yet. Check back shortly.
          </Text>
        ) : userPred ? (
          <View style={{ gap: 4 }}>
            <Text style={styles.body}>
              You predicted: <Text style={{ fontWeight: "800" }}>{userPred.direction?.toUpperCase()}</Text>
            </Text>
            <Text style={styles.hint}>
              Community: ↑{preds.distribution.up ?? 0} / ↓{preds.distribution.down ?? 0}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            <Text style={styles.hint}>
              Where will {displaySymbol(preds.ranges?.symbol ?? "BTC", "crypto")} close today?
            </Text>
            {/* Web .range-grid parity: fixed 2-column grid, neutral
                surface-2 cards — the tinted arrow carries direction. */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {(preds.ranges?.labels ?? []).map((label, i, all) => (
                <Pressable
                  key={i}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ disabled: submitting }}
                  disabled={submitting}
                  onPress={() => void submitRange(i)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    backgroundColor: palette.surface2,
                    borderWidth: 1,
                    borderColor: palette.surface2,
                    borderRadius: 10,
                    paddingHorizontal: 10,
                    paddingVertical: 11,
                    flexBasis: "48.5%",
                    opacity: submitting ? 0.5 : pressed ? 0.8 : 1,
                  })}
                >
                  <Text style={{ color: palette.brandOnTint, fontFamily: "Inter", fontWeight: "700", fontSize: 13, flexShrink: 0 }}>
                    {rangeArrow(label, i, all.length)}
                  </Text>
                  {/* Wrap (web parity), never ellipsize: the amount in the
                      label is the vote choice — truncating it is a bug. */}
                  <Text style={{ color: palette.text, fontFamily: "Inter", fontWeight: "700", fontSize: 13, flexShrink: 1 }} numberOfLines={2}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}
      </View>

      </FadeIn>

      <FadeIn index={1}>
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Leaderboard · last 7 days</Text>
        <Text style={styles.hint}>Only active voters from the last 7 days are shown.</Text>
        {board.entries.length === 0 ? (
          <Text style={styles.hint}>No entries yet.</Text>
        ) : (
          board.entries.map((e, i) => {
            const name = leaderDisplayName(e);
            const isMe = me != null && e.user_id === me;
            return (
              <View
                key={`${e.user_id ?? name}-${i}`}
                style={[styles.row, isMe ? { backgroundColor: palette.surface2, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 6 } : null]}
              >
                <Text style={[styles.hint, { fontWeight: "800", width: 34, fontVariant: ["tabular-nums"] }]}>
                  #{e.rank ?? i + 1}
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                  <View
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 14,
                      // Web parity: brand-tint disc for everyone; the
                      // signed-in user's row keeps the solid brand disc.
                      backgroundColor: isMe ? palette.brand : `${palette.brand}2E`,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Text
                      style={{ color: isMe ? palette.brandInk : palette.brandOnTint, fontFamily: "Inter", fontWeight: "800", fontSize: 12 }}
                    >
                      {name.charAt(0).toUpperCase() || "?"}
                    </Text>
                  </View>
                  <Text
                    style={[styles.body, isMe ? { fontWeight: "800" } : null, { flexShrink: 1 }]}
                    numberOfLines={1}
                  >
                    {name}
                  </Text>
                  {isMe ? (
                    <Text style={{ color: palette.brandOnTint, fontFamily: "Inter", fontWeight: "800", fontSize: 12, flexShrink: 0 }}>
                      (you)
                    </Text>
                  ) : null}
                </View>
                <Text style={[styles.hint, { fontVariant: ["tabular-nums"], flexShrink: 0 }]} numberOfLines={1}>
                  {e.streak ?? 0}d · {e.correct ?? 0}✓
                </Text>
              </View>
            );
          })
        )}
      </View>

      </FadeIn>

      {board.entries.length < 5 ? (
        <FadeIn index={2}>
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Your rank</Text>
          <Text style={styles.hint}>
            {selfRank != null
              ? `You're #${selfRank} this week — keep the streak going.`
              : "Not on the board yet. Vote in today's prediction to get ranked — invite friends from the channel to climb together."}
          </Text>
        </View>
        </FadeIn>
      ) : null}
    </ScreenScroll>
  );
}
