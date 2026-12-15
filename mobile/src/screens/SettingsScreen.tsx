import { Ionicons } from "@expo/vector-icons";
import Constants from "expo-constants";
import { ApiError, friendlyErrorMessage } from "@stridebot/contract/api";
import type { SessionGrant } from "@stridebot/contract/session";
import { THEME_CHOICES, type ThemeChoice } from "@stridebot/contract/theme";
import * as Linking from "expo-linking";
import React, { useCallback, useEffect, useState } from "react";
import { BackHandler, Platform, Pressable, Switch, Text, View } from "react-native";
import type { BriefPrefs, SettingsResponse } from "@stridebot/contract/types";
import { api } from "../api";
import { canEnableAppLock, loadAppLockEnabled, promptAppUnlock, saveAppLockEnabled } from "../appLock";
import {
  awaitAccountDeletion,
  awaitTelegramMerge,
  deleteAccountWithEmail,
  deleteAccountWithSession,
  getFreshAppleIdentityToken,
  isOtpInvalidError,
  linkEmail as linkEmailFlow,
  requestAccountDeletion,
  requestEmailOtp,
  signOut,
  type EmailLinkResult,
} from "../auth";
import { fetchPremiumProduct, purchasePremium, restorePurchases, type BillingProduct } from "../billing";
import { ErrorBox, FadeIn, Field, GhostButton, LoadingView, NoticeBanner, PrimaryButton, ScreenScroll, Segmented, useStyles } from "../components";
import type { IoniconName } from "../dock";
import { applyPrefsPatch, canMergeWithEmail, DEFAULT_BRIEF, isMergedAccount, isPremiumTier, isTimezoneGroupExpanded, isValidCustomTimezone, stepBriefingHour, timezoneRegionFor } from "../prefs";
import { getPushRegistrationState, registerDevicePush, unregisterCurrentPush } from "../push";
import { useRefreshable } from "../hooks";
import type { AppUpdateState } from "../useAppUpdate";
import { sessionManager } from "../session";
import { migrateSessionStorageLock, secureSessionStorage } from "../storage";
import { useShell } from "../store";

interface Identities {
  user_id: number;
  telegram_linked: boolean;
  email: string | null;
  interfaces: { interface: string; external_id: string }[];
}

async function adoptGrant(data: { token?: string; expires_at?: number }, fallback: string): Promise<void> {
  if (!data.token) throw new ApiError(401, fallback);
  const grant: SessionGrant = { token: data.token, expiresAt: data.expires_at ?? Date.now() / 1000 + 3600 };
  await sessionManager.setGrant(grant);
}

// ── Preference cards (web Mini App Settings parity) ──────────────────────────
// Vocabularies mirror the bot's single-source lists (web
// contracts.generated.ts); every save POSTs /api/miniapp/settings, the
// same endpoint the web uses, optimistically with rollback on failure.

const BRIEF_SECTIONS: { key: keyof BriefPrefs; label: string; desc: string }[] = [
  { key: "show_market_snapshot", label: "Market Snapshot", desc: "Top coins, fear & greed, direction" },
  { key: "show_signal_of_day", label: "Signal of the Day", desc: "Today's key signal" },
  { key: "show_watchlist", label: "Watchlist", desc: "Your watched assets recap" },
  { key: "show_risk_today", label: "Risk Today", desc: "Regime and risk context" },
];
const CURRENCIES: { value: string; prefix: string }[] = [
  { value: "USD", prefix: "$" },
  { value: "EUR", prefix: "€" },
  { value: "GBP", prefix: "£" },
  { value: "NGN", prefix: "₦" },
  { value: "JPY", prefix: "¥" },
  { value: "BRL", prefix: "R$" },
  { value: "BTC", prefix: "₿" },
];
const RISK_LEVELS = [
  { value: "conservative", label: "Conservative", hint: "Capital preservation, low-risk setups only" },
  { value: "balanced", label: "Balanced", hint: "A mix of steady and growth ideas" },
  { value: "aggressive", label: "Aggressive", hint: "High-risk, high-reward opportunities" },
];
const NOTIF_LEVELS = [
  { value: "quiet", label: "Quiet", hint: "Only price alerts + portfolio updates" },
  { value: "balanced", label: "Balanced", hint: "Daily brief + important intelligence" },
  { value: "alerts", label: "Everything", hint: "All digests, intel and briefs as they happen" },
];
const NOTIF_CHANNELS = [
  { value: "app", label: "App only", hint: "Notifications land in this app (inbox + push) — no Telegram DMs" },
  { value: "telegram", label: "Telegram only", hint: "Telegram DMs only — nothing lands in the app inbox" },
  { value: "both", label: "Both", hint: "Telegram DM plus a copy in this app" },
];
const MARKETS = [
  { key: "us", label: "US Markets" },
  { key: "europe", label: "Europe" },
  { key: "uk", label: "UK" },
  { key: "nigeria", label: "Nigeria" },
  { key: "asia", label: "Asia" },
  { key: "global_crypto", label: "Global Crypto" },
];
const STYLE_LEVELS = [
  {
    value: "detailed",
    label: "Detailed",
    example: "BTC is up 2.4% today, driven by ETF inflows and a weaker dollar. Support at $66,000 holds; $69,000 is the level to watch.",
  },
  { value: "balanced", label: "Balanced", example: "BTC is up 2.4% today on ETF inflows. Support $66,000, resistance $69,000." },
  { value: "concise", label: "Concise", example: "BTC +2.4% today. Support $66,000 / resistance $69,000." },
];
const TIMEZONE_GROUPS: { region: string; options: { label: string; value: string }[] }[] = [
  {
    region: "Africa",
    options: [
      { label: "Lagos / Abuja (WAT)", value: "Africa/Lagos" },
      { label: "Nairobi (EAT)", value: "Africa/Nairobi" },
      { label: "Johannesburg (SAST)", value: "Africa/Johannesburg" },
      { label: "Cairo (EET)", value: "Africa/Cairo" },
      { label: "Accra (GMT)", value: "Africa/Accra" },
    ],
  },
  {
    region: "Europe",
    options: [
      { label: "London (GMT/BST)", value: "Europe/London" },
      { label: "Paris / Berlin (CET)", value: "Europe/Paris" },
      { label: "Amsterdam (CET)", value: "Europe/Amsterdam" },
    ],
  },
  {
    region: "Americas",
    options: [
      { label: "New York (ET)", value: "America/New_York" },
      { label: "Chicago (CT)", value: "America/Chicago" },
      { label: "Los Angeles (PT)", value: "America/Los_Angeles" },
      { label: "Toronto (ET)", value: "America/Toronto" },
      { label: "São Paulo (BRT)", value: "America/Sao_Paulo" },
    ],
  },
  {
    region: "Asia / Pacific",
    options: [
      { label: "Dubai (GST)", value: "Asia/Dubai" },
      { label: "Singapore (SGT)", value: "Asia/Singapore" },
      { label: "Hong Kong (HKT)", value: "Asia/Hong_Kong" },
      { label: "Tokyo (JST)", value: "Asia/Tokyo" },
      { label: "Sydney (AEST)", value: "Australia/Sydney" },
    ],
  },
  { region: "UTC", options: [{ label: "UTC", value: "UTC" }] },
];
const PRIVACY_LINES = [
  "I store: your Telegram user id, username, timezone, watchlist, portfolio, alerts, conversation history, and (if memory is ON) extracted preferences.",
  "Purpose: personalised financial intelligence.",
  "Retention: chat history capped at 100 messages; summaries 90 days; embeddings 90 days by default; security events 30 days; other data until you delete it.",
  "Your rights: /forget erases all memories; /clear wipes conversation history; /settings toggles memory. Data is never sold.",
  "Contact: @Chapo_Ray",
];

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Card header: small icon disc + title (+ optional right-side status). */
function CardTitle({
  icon,
  title,
  iconColor,
  right,
}: {
  icon: IoniconName;
  title: string;
  iconColor?: string;
  right?: React.ReactNode;
}) {
  const { palette } = useShell();
  return (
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
        <Ionicons name={icon} size={17} color={iconColor ?? palette.brandOnTint} />
      </View>
      <Text style={{ color: palette.text, fontFamily: "Inter", fontSize: 16, fontWeight: "800", flex: 1 }}>{title}</Text>
      {right}
    </View>
  );
}

/** Small semibold label above a control group inside a card. */
function GroupLabel({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  return <Text style={[styles.hint, { fontWeight: "700", marginTop: 6 }]}>{children}</Text>;
}

function ToggleRow({
  label,
  desc,
  value,
  onChange,
  divider = false,
}: {
  label: string;
  desc?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  /** Hairline above the row (list rhythm inside a card). */
  divider?: boolean;
}) {
  const styles = useStyles();
  const { palette } = useShell();
  return (
    <View
      style={[
        styles.row,
        { paddingVertical: 8 },
        divider ? { borderTopWidth: 1, borderTopColor: palette.surface2 } : null,
      ]}
    >
      <View style={{ flex: 1 }}>
        <Text style={styles.body}>{label}</Text>
        {desc ? <Text style={styles.hint}>{desc}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        // OFF track uses hint gray (surface2 is nearly invisible
        // against the card in dark theme); white thumb in both
        // themes (palette.surface as thumb was dark-on-teal in
        // dark mode, rendering as a clipped crescent).
        trackColor={{ false: palette.hint, true: palette.brand }}
        thumbColor="#FFFFFF"
        accessibilityLabel={label}
      />
    </View>
  );
}

function RadioRow({
  label,
  meta,
  selected,
  onPress,
}: {
  label: string;
  /** Muted right-aligned secondary value (e.g. IANA zone name). */
  meta?: string;
  selected: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { palette } = useShell();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { paddingVertical: 7, paddingHorizontal: 10, borderRadius: 10, gap: 9 },
        selected ? { backgroundColor: palette.surface2 } : null,
        pressed ? { opacity: 0.75 } : null,
      ]}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: 9,
          borderWidth: 2,
          borderColor: selected ? palette.brandOnTint : palette.hint,
          alignItems: "center",
          justifyContent: "center",
        }}
        accessibilityElementsHidden
      >
        {selected ? (
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette.brandOnTint }} />
        ) : null}
      </View>
      <Text style={[styles.body, { flex: 1, fontSize: 14 }]}>{label}</Text>
      {meta ? <Text style={[styles.hint, { fontSize: 12 }]}>{meta}</Text> : null}
      {selected ? <Ionicons name="checkmark" size={16} color={palette.brandOnTint} /> : null}
    </Pressable>
  );
}

function StepButton({
  icon,
  label,
  onPress,
}: {
  icon: IoniconName;
  label: string;
  onPress: () => void;
}) {
  const { palette } = useShell();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({
        width: 38,
        height: 38,
        borderRadius: 19,
        backgroundColor: palette.surface2,
        alignItems: "center",
        justifyContent: "center",
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ionicons name={icon} size={18} color={palette.text} />
    </Pressable>
  );
}

type SettingsSectionKey =
  | "appearance"
  | "briefs"
  | "portfolio"
  | "market"
  | "notifications"
  | "style"
  | "timezone"
  | "memory"
  | "merge"
  | "delete";

const SECTION_TITLES: Record<SettingsSectionKey, string> = {
  appearance: "Appearance",
  briefs: "Briefs",
  portfolio: "Portfolio",
  market: "Market focus",
  notifications: "Notifications",
  style: "Style",
  timezone: "Timezone",
  memory: "Memory & Privacy",
  merge: "Merge accounts",
  delete: "Delete account",
};

/** Settings home row (web Mini App parity): icon disc · label · current
 * value · chevron. Tapping opens the section; without onPress it is a
 * static status row (no chevron, not tappable). */
function HomeRow({
  icon,
  label,
  value,
  danger = false,
  divider = false,
  onPress,
}: {
  icon: IoniconName;
  label: string;
  value?: string;
  danger?: boolean;
  divider?: boolean;
  onPress?: () => void;
}) {
  const { palette } = useShell();
  const tint = danger ? palette.loss : palette.brandOnTint;
  const rowStyle = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 11,
    paddingVertical: 9,
    ...(divider ? { borderTopWidth: 1, borderTopColor: palette.surface2 } : null),
  };
  const inner = (
    <>
      <View
        style={{
          width: 34,
          height: 34,
          borderRadius: 17,
          backgroundColor: palette.surface2,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Ionicons name={icon} size={18} color={tint} />
      </View>
      <Text
        style={{
          color: danger ? palette.loss : palette.text,
          fontFamily: "Inter",
          fontSize: 15,
          fontWeight: danger ? "700" : "600",
          flex: 1,
        }}
      >
        {label}
      </Text>
      {value ? (
        <Text style={{ color: palette.hint, fontFamily: "Inter", fontSize: 13 }} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {onPress ? <Ionicons name="chevron-forward" size={16} color={palette.hint} /> : null}
    </>
  );
  if (!onPress) {
    return (
      <View accessibilityLabel={value ? `${label}, ${value}` : label} style={rowStyle}>
        {inner}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      onPress={onPress}
      style={({ pressed }) => [rowStyle, pressed ? { opacity: 0.65 } : null]}
    >
      {inner}
    </Pressable>
  );
}

/** Section header (web parity): back disc + section title (+ optional status). */
function SectionHead({ title, onBack, right }: { title: string; onBack: () => void; right?: React.ReactNode }) {
  const { palette } = useShell();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to settings"
        onPress={onBack}
        hitSlop={6}
        style={({ pressed }) => ({
          width: 34,
          height: 34,
          borderRadius: 17,
          backgroundColor: palette.surface2,
          alignItems: "center",
          justifyContent: "center",
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Ionicons name="chevron-back" size={18} color={palette.brandOnTint} />
      </Pressable>
      <Text style={{ color: palette.text, fontFamily: "Inter", fontSize: 20, fontWeight: "800", flex: 1 }}>{title}</Text>
      {right}
    </View>
  );
}

export function SettingsScreen({
  onSignedOut,
  onAccountChanged,
  appUpdate,
}: {
  onSignedOut: () => void;
  /** A flow adopted a different canonical's session (Telegram link /
   * merge): remount the shell so every screen refetches as the new
   * account instead of showing the previous one's cached data. */
  onAccountChanged?: () => void;
  /** In-app APK update state (Shell-owned hook): when a newer
   * sideload build exists, Settings shows the update card here —
   * downloads never interrupt the chat with dialogs or pills. */
  appUpdate?: AppUpdateState;
}) {
  const styles = useStyles();
  const { palette, themeChoice, setThemeChoice } = useShell();
  const { data, error, loading, refreshing, refresh } = useRefreshable(() =>
    api<Identities>("/api/miniapp/auth/identities"),
  );
  const {
    data: prefs,
    error: prefsError,
    refresh: refreshPrefs,
    setData: setPrefs,
  } = useRefreshable(() => api<SettingsResponse>("/api/miniapp/settings"));
  // Tier drives the premium card (active vs subscribe). Bootstrap
  // already resolves admin/premium server-side; the card must not
  // upsell a paid account just because a store product exists.
  const { data: boot, refresh: refreshBoot } = useRefreshable(() =>
    api<{ tier?: string }>("/api/miniapp/bootstrap"),
  );
  const premiumTier = isPremiumTier(boot?.tier);
  // App lock (local OS verification gate, see src/appLock.ts): pref
  // read once on mount; toggling either way requires a fresh OS
  // prompt so nobody holding an unlocked phone can silently turn
  // the lock off. The switch is controlled by `appLock` state, so a
  // cancelled prompt snaps it back.
  const [appLock, setAppLock] = useState(false);
  useEffect(() => {
    let alive = true;
    loadAppLockEnabled().then((v) => {
      if (alive) setAppLock(v);
    });
    return () => {
      alive = false;
    };
  }, []);
  const onToggleAppLock = useCallback(async (value: boolean) => {
    if (value) {
      if (!(await canEnableAppLock())) {
        setNotice(
          "App lock needs biometric or device-passcode unlock, which isn't available on this device.",
        );
        return;
      }
      if (!(await promptAppUnlock("Enable app lock"))) return;
      // Migrate the stored grant to auth-bound SecureStore BEFORE
      // flipping the pref: a cancelled migration prompt (Android
      // prompts on the bound write) aborts with the lock still off.
      try {
        const grant = sessionManager.peek() ?? (await secureSessionStorage.load());
        if (grant) await migrateSessionStorageLock(true, grant);
      } catch {
        setNotice("Couldn't enable app lock — please try again.");
        return;
      }
      await saveAppLockEnabled(true);
      setAppLock(true);
      setNotice("App lock on — StrideBot will ask for Face ID, fingerprint, or your passcode when opened.");
    } else {
      if (!(await promptAppUnlock("Disable app lock"))) return;
      // Load while still bound (OS prompt), then migrate back to a
      // plain item BEFORE flipping the pref off, so a cancelled
      // prompt aborts with the lock still on.
      try {
        const grant = sessionManager.peek() ?? (await secureSessionStorage.load());
        if (grant) await migrateSessionStorageLock(false, grant);
      } catch {
        setNotice("Couldn't disable app lock — please try again.");
        return;
      }
      await saveAppLockEnabled(false);
      setAppLock(false);
    }
  }, []);
  const [tzQuery, setTzQuery] = useState("");
  const [tzOpen, setTzOpen] = useState<Record<string, boolean>>({});
  const [customTz, setCustomTz] = useState("");
  const [tzError, setTzError] = useState<string | null>(null);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  // Collapsed like the web Mini App: "home" is the row list; a section
  // key shows only that section behind a back header.
  const [section, setSection] = useState<"home" | SettingsSectionKey>("home");
  const goHome = useCallback(() => setSection("home"), []);
  useEffect(() => {
    if (section === "home") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      goHome();
      return true;
    });
    return () => sub.remove();
  }, [section, goHome]);

  // Optimistic preference save with rollback (web parity): apply the
  // patch locally, POST it, restore the previous settings on failure.
  const savePref = useCallback(
    async (patch: Record<string, unknown>) => {
      if (!prefs) return;
      const prev = prefs;
      setPrefs(applyPrefsPatch(prev, patch));
      try {
        await api("/api/miniapp/settings", { method: "POST", body: JSON.stringify(patch) });
        if ("timezone" in patch) void refreshPrefs(); // server value is truth for zones
      } catch (e) {
        setPrefs(prev);
        setNotice(e instanceof Error ? friendlyErrorMessage(e) : "Save failed.");
      }
    },
    [prefs, refreshPrefs, setPrefs],
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Push-registration diagnostics (native only): mirrors the last
  // registerDevicePush outcome so a silent registration failure is
  // visible here instead of presenting as "no notification unless I
  // open the app".
  const [, setPushDiagTick] = useState(0);
  const pushDiag = getPushRegistrationState();
  const retryPushRegistration = useCallback(async () => {
    await registerDevicePush();
    setPushDiagTick((t) => t + 1);
  }, []);
  const [linkEmail, setLinkEmail] = useState("");
  const [linkCode, setLinkCode] = useState("");
  const [mergeConfirmed, setMergeConfirmed] = useState(false);
  // Merge-by-email starts hidden; a link attempt that 409s (the
  // address belongs to another account) reveals it — until then it
  // is just clutter under Merge via Telegram on a Telegram account
  // that is trying to link an email for the first time.
  const [mergeByEmailRevealed, setMergeByEmailRevealed] = useState(false);
  const [billingProduct, setBillingProduct] = useState<BillingProduct | null>(null);
  const [billingBusy, setBillingBusy] = useState(false);
  const [deleteStage, setDeleteStage] = useState<
    | { kind: "idle" }
    | { kind: "telegram"; code: string; deepLink: string }
    | { kind: "email"; email: string }
    | { kind: "session"; providers: string[] }
  >({ kind: "idle" });
  const [deleteCode, setDeleteCode] = useState("");

  useEffect(() => {
    let alive = true;
    void fetchPremiumProduct()
      .then((p) => {
        if (alive) setBillingProduct(p);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const finishDeletion = useCallback(async () => {
    await unregisterCurrentPush();
    await signOut();
    onSignedOut();
  }, [onSignedOut]);

  const checkTelegramDeletion = useCallback(
    async (code: string) =>
      act(async () => {
        const poll = await awaitAccountDeletion(code, { attempts: 40, intervalMs: 3000 });
        if (poll.status === "deleted") {
          await finishDeletion();
          return "Account deleted.";
        }
        if (poll.status === "pending") {
          return "Still waiting for Telegram confirmation — finish it there, then check again.";
        }
        return `Deletion ${poll.status} — your account was not deleted.`;
      }),
    // `act` is declared below; the closure only runs after render, by
    // which time the binding is initialized.
    [finishDeletion], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const act = useCallback(
    async (fn: () => Promise<string>) => {
      setBusy(true);
      setNotice(null);
      try {
        setNotice(await fn());
      } catch (e) {
        setNotice(friendlyErrorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const sendOtpTo = useCallback(
    (email: string) =>
      act(async () => {
        await requestEmailOtp(email.trim());
        return `Code sent to ${email.trim()} (10 min expiry).`;
      }),
    [act],
  );

  // One shared acknowledgment for every consequential action in the
  // merge card (link email / merge via Telegram / merge by email).
  // Rendered in exactly one spot at a time — in the link form while
  // no email is linked, otherwise above Merge via Telegram — and
  // every gated button also re-checks it in its handler (the merge
  // request bodies always send confirm:true, so this tick is the
  // user's consent, not just a disabled attribute).
  const ackCheckbox = (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: mergeConfirmed }}
      accessibilityLabel="I understand merging is irreversible"
      onPress={() => setMergeConfirmed((v) => !v)}
      style={styles.row}
    >
      <Ionicons
        name={mergeConfirmed ? "checkbox-outline" : "square-outline"}
        size={22}
        color={mergeConfirmed ? palette.brandOnTint : palette.hint}
      />
      <Text style={[styles.body, { flex: 1 }]}>I understand merging is irreversible</Text>
    </Pressable>
  );

  // Settings-home row values (web parity summaries).
  const briefMerged = { ...DEFAULT_BRIEF, ...(prefs?.brief ?? {}) };
  const briefEnabled = BRIEF_SECTIONS.filter((s) => Boolean(briefMerged[s.key])).length;
  const briefHour = prefs?.brief?.briefing_time;
  const briefHourLabel = `${String(briefHour ?? 7).padStart(2, "0")}:00`;
  const briefValue = `${briefHourLabel}${briefHour == null ? " default" : ""} · ${briefEnabled}/4 sections`;
  const marketValue =
    MARKETS.find((m) => m.key === (prefs?.market ?? "global_crypto"))?.label ?? "Global Crypto";
  const notifChannelValue =
    NOTIF_CHANNELS.find((c) => c.value === (prefs?.notification_channel ?? "both"))?.label ?? "Both";
  const notifValue = `${notifChannelValue} · ${
    NOTIF_LEVELS.find((n) => n.value === (prefs?.notification_level ?? "balanced"))?.label ?? "Balanced"
  }`;
  const styleValue =
    STYLE_LEVELS.find((s) => s.value === (prefs?.communication_style ?? "balanced"))?.label ?? "Balanced";
  const memoryOn = prefs?.memory_enabled ?? true;

  if (loading && !data) return <LoadingView label="Loading settings…" />;

  return (
    <ScreenScroll
      refreshing={refreshing}
      onRefresh={() => {
        void refresh();
        void refreshBoot();
        void refreshPrefs();
      }}
      scrollKey={`settings-${section}`}
    >
      {section === "home" ? (
        <Text style={styles.title}>Settings</Text>
      ) : (
        <SectionHead
          title={SECTION_TITLES[section]}
          onBack={goHome}
          right={
            section === "memory" ? (
              <View
                style={{
                  backgroundColor: memoryOn ? palette.brand : palette.surface2,
                  borderRadius: 999,
                  paddingHorizontal: 10,
                  paddingVertical: 3,
                }}
              >
                <Text
                  style={{
                    color: memoryOn ? palette.brandInk : palette.hint,
                    fontFamily: "Inter",
                    fontSize: 11,
                    fontWeight: "800",
                  }}
                >
                  {memoryOn ? "ON" : "OFF"}
                </Text>
              </View>
            ) : undefined
          }
        />
      )}
      {error ? <ErrorBox message={error} /> : null}
      {notice ? (
        <NoticeBanner message={notice} />
      ) : null}

      {/* Section-keyed entrance: remounts (and re-fades) per section. */}
      <FadeIn key={section} index={0}>
      <View style={{ gap: 14 }}>
      {section === "home" ? (
      <>
      <View style={styles.card}>
        <CardTitle icon="person-circle-outline" title="Account" />
        {data ? (
          <>
            <Text style={styles.body}>
              {data.telegram_linked ? "Telegram account linked" : "App account"}
              {data.email ? ` · ${data.email}` : " · no email linked"}
            </Text>
            {data.interfaces.length > 0 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {data.interfaces.map((i) => (
                  <View
                    key={`${i.interface}-${i.external_id}`}
                    style={{
                      backgroundColor: palette.surface2,
                      borderRadius: 999,
                      paddingHorizontal: 9,
                      paddingVertical: 3,
                    }}
                  >
                    <Text style={{ color: palette.hint, fontFamily: "Inter", fontSize: 11, fontWeight: "700" }}>
                      {capitalize(i.interface)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        ) : null}
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Privacy policy"
          hitSlop={8}
          onPress={() => void Linking.openURL("https://stridebot.streetleveltechlab.com/privacy")}
          style={{ flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start" }}
        >
          <Text style={{ color: palette.brandOnTint, fontFamily: "Inter", fontWeight: "700", fontSize: 14 }}>Privacy policy</Text>
          <Ionicons name="open-outline" size={14} color={palette.brandOnTint} />
        </Pressable>
      </View>

      <View style={styles.card}>
        <CardTitle icon="diamond-outline" title="StrideBot Premium" iconColor={palette.premiumGold} />
        {boot && !premiumTier ? (
          <Text style={styles.body}>
            Premium unlocks portfolio tracking, unlimited tracks and priority answers. Premium bought in
            Telegram already counts here — no second purchase needed.
          </Text>
        ) : null}
        {premiumTier ? (
          <View style={[styles.row, { justifyContent: "flex-start" }]}>
            <Ionicons name="checkmark-circle-outline" size={18} color={palette.premiumGold} />
            <Text style={[styles.body, { flex: 1 }]}>
              {boot?.tier === "admin"
                ? "Premium active — administrator account, all features unlocked."
                : "Premium active — all features unlocked."}
            </Text>
          </View>
        ) : boot && billingProduct?.displayPrice ? (
          <>
            <PrimaryButton
              label={billingBusy ? "Working…" : `Subscribe — ${billingProduct.displayPrice}/month`}
              disabled={billingBusy}
              onPress={() =>
                void (async () => {
                  setBillingBusy(true);
                  try {
                    const res = await purchasePremium();
                    setNotice(`Premium active until ${new Date(res.expires_at).toLocaleDateString()}.`);
                    void refresh();
                    void refreshBoot();
                  } catch (e) {
                    setNotice(e instanceof Error ? friendlyErrorMessage(e) : "Purchase failed.");
                  } finally {
                    setBillingBusy(false);
                  }
                })()
              }
            />
            <GhostButton
              label="Restore purchases"
              disabled={billingBusy}
              onPress={() =>
                void (async () => {
                  setBillingBusy(true);
                  try {
                    const res = await restorePurchases();
                    setNotice(
                      res
                        ? `Premium restored until ${new Date(res.expires_at).toLocaleDateString()}.`
                        : "No previous purchase found on this store account.",
                    );
                    if (res) {
                      void refresh();
                      void refreshBoot();
                    }
                  } catch (e) {
                    setNotice(e instanceof Error ? friendlyErrorMessage(e) : "Restore failed.");
                  } finally {
                    setBillingBusy(false);
                  }
                })()
              }
            />
          </>
        ) : (
          <Text style={styles.hint}>Subscribe anytime in the Telegram bot with /premium.</Text>
        )}
      </View>
      </>
      ) : null}

      {section === "appearance" ? (
      <View style={styles.card}>
        <Segmented
          stretch
          label="Theme"
          options={THEME_CHOICES.map((c) => ({ value: c.value, label: c.label }))}
          value={themeChoice}
          onChange={(v) => setThemeChoice(v as ThemeChoice)}
        />
        <Text style={styles.hint}>First launch follows your system theme.</Text>
      </View>
      ) : null}

      {prefsError ? <ErrorBox message={prefsError} /> : null}

      {section === "home" ? (
        <>
          <View style={styles.card}>
            <CardTitle icon="options-outline" title="Preferences" />
            <HomeRow icon="color-palette-outline" label="Appearance" value={capitalize(themeChoice)} onPress={() => setSection("appearance")} />
            <HomeRow divider icon="clipboard-outline" label="Briefs" value={briefValue} onPress={() => setSection("briefs")} />
            <HomeRow divider icon="wallet-outline" label="Portfolio" value={prefs?.currency ?? "USD"} onPress={() => setSection("portfolio")} />
            <HomeRow divider icon="globe-outline" label="Market focus" value={marketValue} onPress={() => setSection("market")} />
            <HomeRow divider icon="notifications-outline" label="Notifications" value={notifValue} onPress={() => setSection("notifications")} />
            <HomeRow divider icon="chatbubble-outline" label="Style" value={styleValue} onPress={() => setSection("style")} />
            <HomeRow divider icon="time-outline" label="Timezone" value={prefs?.timezone ?? "—"} onPress={() => setSection("timezone")} />
            <HomeRow divider icon="shield-checkmark-outline" label="Memory & Privacy" value={memoryOn ? "ON" : "OFF"} onPress={() => setSection("memory")} />
          </View>

          {appUpdate?.manifest ? (
            <View style={styles.card}>
              <CardTitle icon="download-outline" title="App update" />
              <Text style={[styles.body, { fontWeight: "800" }]}>
                StrideBot {appUpdate.manifest.version_name} is available
              </Text>
              {appUpdate.manifest.changelog ? (
                <Text style={styles.hint}>{appUpdate.manifest.changelog}</Text>
              ) : null}
              {appUpdate.error ? <ErrorBox message={appUpdate.error} /> : null}
              {!appUpdate.canSelfInstall ? (
                <>
                  <Text style={styles.hint}>
                    This build can&apos;t install updates automatically. Download the latest version, then install it
                    over this app — your data stays.
                  </Text>
                  <PrimaryButton
                    label="Download latest version"
                    onPress={() => {
                      const url = appUpdate.manifest?.apk_url;
                      if (url) void Linking.openURL(url);
                    }}
                  />
                  {!appUpdate.mandatory ? (
                    <GhostButton label="Not now" onPress={appUpdate.dismiss} />
                  ) : null}
                </>
              ) : appUpdate.downloading ? (
                <>
                  <View
                    style={{
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: palette.surface2,
                      overflow: "hidden",
                    }}
                  >
                    <View
                      style={{
                        height: 6,
                        width: `${Math.round(appUpdate.progress * 100)}%`,
                        backgroundColor: palette.brand,
                      }}
                    />
                  </View>
                  <View style={[styles.row, { justifyContent: "space-between" }]}>
                    <Text style={styles.hint}>
                      Downloading… {Math.round(appUpdate.progress * 100)}%
                    </Text>
                    <GhostButton label="Cancel" onPress={appUpdate.cancelDownload} />
                  </View>
                </>
              ) : appUpdate.ready ? (
                <>
                  <Text style={styles.hint}>Download complete.</Text>
                  <PrimaryButton label="Install update" onPress={appUpdate.install} />
                  {!appUpdate.mandatory ? (
                    <GhostButton label="Not now" onPress={appUpdate.dismiss} />
                  ) : null}
                </>
              ) : (
                <>
                  <PrimaryButton label="Download update" onPress={appUpdate.startDownload} />
                  {!appUpdate.mandatory ? (
                    <GhostButton label="Not now" onPress={appUpdate.dismiss} />
                  ) : null}
                </>
              )}
            </View>
          ) : null}

          {appUpdate &&
          !appUpdate.manifest &&
          appUpdate.checking &&
          appUpdate.latestVersionCode == null &&
          !appUpdate.checkError ? (
            <View style={styles.card}>
              <CardTitle icon="download-outline" title="App update" />
              <Text style={styles.hint}>Checking for updates…</Text>
            </View>
          ) : null}
          {appUpdate && !appUpdate.manifest && appUpdate.checkError ? (
            <View style={styles.card}>
              <CardTitle icon="download-outline" title="App update" />
              <Text style={styles.hint}>
                {appUpdate.checkError === "network"
                  ? "Couldn't check for updates — check your connection, then reopen the app."
                  : appUpdate.checkError === "unverified"
                    ? "Couldn't verify the latest update. Please try again later."
                    : "Couldn't check for updates. Please try again later."}
              </Text>
            </View>
          ) : null}
          {appUpdate &&
          !appUpdate.manifest &&
          !appUpdate.checkError &&
          appUpdate.latestVersionCode != null &&
          appUpdate.currentVersionCode != null &&
          appUpdate.latestVersionCode > appUpdate.currentVersionCode ? (
            <View style={styles.card}>
              <CardTitle icon="download-outline" title="App update" />
              <Text style={styles.body}>StrideBot v{appUpdate.latestVersionCode} is available</Text>
              <GhostButton label="Show update" onPress={appUpdate.reshow} />
            </View>
          ) : null}

          {appUpdate &&
          !appUpdate.manifest &&
          !appUpdate.checkError &&
          appUpdate.latestVersionCode != null &&
          appUpdate.currentVersionCode != null &&
          appUpdate.latestVersionCode <= appUpdate.currentVersionCode ? (
            <View style={styles.card}>
              <CardTitle icon="download-outline" title="App update" />
              <Text style={styles.hint}>You&apos;re on the latest version (build {appUpdate.currentVersionCode}).</Text>
            </View>
          ) : null}

          <View style={styles.card}>
            <CardTitle icon="key-outline" title="Account management" />
            <HomeRow
              icon="mail-outline"
              label="Link an email"
              value={data?.email ? "Linked" : "Not linked"}
              onPress={data?.email ? undefined : () => setSection("merge")}
            />
            <HomeRow divider icon="git-merge-outline" label="Merge accounts" onPress={() => setSection("merge")} />
            <ToggleRow
              divider
              label="App lock"
              desc="Require Face ID, fingerprint, or passcode to open StrideBot"
              value={appLock}
              onChange={(v) => void onToggleAppLock(v)}
            />
          </View>

          <View style={[styles.card, { borderLeftWidth: 3, borderLeftColor: palette.loss }]}>
            <HomeRow danger icon="trash-outline" label="Delete account" onPress={() => setSection("delete")} />
          </View>
        </>
      ) : null}

      {section !== "home" &&
      section !== "appearance" &&
      section !== "merge" &&
      section !== "delete" &&
      !prefs &&
      !prefsError ? (
        <LoadingView label="Loading preferences…" />
      ) : null}
      {section === "briefs" && prefs ? (
          <View style={styles.card}>
            {BRIEF_SECTIONS.map((s, i) => (
              <ToggleRow
                key={s.key}
                divider={i > 0}
                label={s.label}
                desc={s.desc}
                value={Boolean({ ...DEFAULT_BRIEF, ...(prefs.brief ?? {}) }[s.key])}
                onChange={(v) =>
                  void savePref({ brief: { ...DEFAULT_BRIEF, ...(prefs.brief ?? {}), [s.key]: v } })
                }
              />
            ))}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12, marginTop: 4 }}>
              <StepButton
                icon="remove"
                label="One hour earlier"
                onPress={() => void savePref({ briefing_time: stepBriefingHour(prefs.brief?.briefing_time, -1) })}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Reset briefing hour to default"
                onPress={() => void savePref({ briefing_time: null })}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  backgroundColor: palette.surface2,
                  borderRadius: 999,
                  paddingHorizontal: 14,
                  paddingVertical: 9,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Ionicons name="time-outline" size={16} color={palette.brandOnTint} />
                <Text style={[styles.body, { fontWeight: "800", fontSize: 15 }]}>
                  {String(prefs.brief?.briefing_time ?? 7).padStart(2, "0")}:00
                  {prefs.brief?.briefing_time == null ? (
                    <Text style={[styles.hint, { fontWeight: "600" }]}> (default)</Text>
                  ) : null}
                </Text>
              </Pressable>
              <StepButton
                icon="add"
                label="One hour later"
                onPress={() => void savePref({ briefing_time: stepBriefingHour(prefs.brief?.briefing_time, 1) })}
              />
            </View>
            <Text style={styles.hint}>Tap the hour to reset to the 07:00 default. Briefs arrive in chat (and Telegram).</Text>
          </View>
      ) : null}

      {section === "portfolio" && prefs ? (
          <View style={styles.card}>
            <GroupLabel>Display currency</GroupLabel>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {CURRENCIES.map((c) => {
                const active = (prefs.currency ?? "USD") === c.value;
                return (
                  <Pressable
                    key={c.value}
                    accessibilityRole="button"
                    accessibilityLabel={c.value}
                    accessibilityState={{ selected: active }}
                    onPress={() => void savePref({ currency: c.value })}
                    style={{
                      borderRadius: 999,
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      backgroundColor: active ? palette.brand : palette.surface2,
                    }}
                  >
                    <Text style={{ color: active ? palette.brandInk : palette.text, fontFamily: "Inter", fontWeight: "700", fontSize: 13 }}>
                      {c.prefix} {c.value}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <ToggleRow
              label="Buying opportunity alerts"
              value={prefs.portfolio_alerts ?? true}
              onChange={(v) => void savePref({ portfolio_alerts: v })}
            />
            <GroupLabel>Risk appetite</GroupLabel>
            <Segmented
              stretch
              label="Risk appetite"
              options={RISK_LEVELS.map((r) => ({ value: r.value, label: r.label }))}
              value={prefs.risk_appetite ?? "balanced"}
              onChange={(v) => void savePref({ risk_appetite: v })}
            />
            <Text style={styles.hint}>
              {RISK_LEVELS.find((r) => r.value === (prefs.risk_appetite ?? "balanced"))?.hint}
            </Text>
          </View>
      ) : null}

      {section === "market" && prefs ? (
          <View style={styles.card}>
            <Text style={styles.hint}>Tailors news, briefs, and suggestions to your region.</Text>
            {MARKETS.map((m) => (
              <RadioRow
                key={m.key}
                label={m.label}
                selected={(prefs.market ?? "global_crypto") === m.key}
                onPress={() => void savePref({ market: m.key })}
              />
            ))}
          </View>
      ) : null}

      {section === "notifications" && prefs ? (
          <View style={styles.card}>
            <GroupLabel>Deliver notifications to</GroupLabel>
            <Segmented
              stretch
              label="Deliver notifications to"
              options={NOTIF_CHANNELS.map((c) => ({ value: c.value, label: c.label }))}
              value={prefs.notification_channel ?? "both"}
              onChange={(v) => void savePref({ notification_channel: v })}
            />
            <Text style={styles.hint}>
              {NOTIF_CHANNELS.find((c) => c.value === (prefs.notification_channel ?? "both"))?.hint}
              {". Applies to briefs, alerts and digests — replies to messages you send in Telegram are unaffected."}
            </Text>
            {Platform.OS !== "web" ? (
              <>
                <GroupLabel>Push on this device</GroupLabel>
                {pushDiag.error ? (
                  <>
                    <Text style={styles.hint}>{pushDiag.error}. Until this is fixed, notifications only appear when you open the app.</Text>
                    {pushDiag.permissionStatus === "denied" ? (
                      <GhostButton label="Open system notification settings" onPress={() => void Linking.openSettings()} />
                    ) : null}
                    <GhostButton label="Retry push registration" disabled={busy} onPress={() => void retryPushRegistration()} />
                  </>
                ) : pushDiag.token ? (
                  <Text style={styles.hint}>Registered — notifications can arrive while the app is closed.</Text>
                ) : (
                  <>
                    <Text style={styles.hint}>Not registered yet on this device.</Text>
                    <GhostButton label="Register push on this device" disabled={busy} onPress={() => void retryPushRegistration()} />
                  </>
                )}
              </>
            ) : null}
            <ToggleRow divider label="Daily coach + weekly report" value={prefs.weekly_report ?? true} onChange={(v) => void savePref({ weekly_report: v })} />
            <ToggleRow divider label="Price alerts" value={prefs.price_alerts ?? true} onChange={(v) => void savePref({ price_alerts: v })} />
            <ToggleRow divider label="Intelligence digests" value={prefs.intel_digests ?? true} onChange={(v) => void savePref({ intel_digests: v })} />
            <GroupLabel>Digest appetite</GroupLabel>
            <Segmented
              stretch
              label="Digest appetite"
              options={NOTIF_LEVELS.map((n) => ({ value: n.value, label: n.label }))}
              value={prefs.notification_level ?? "balanced"}
              onChange={(v) => void savePref({ notification_level: v })}
            />
            <Text style={styles.hint}>
              {NOTIF_LEVELS.find((n) => n.value === (prefs.notification_level ?? "balanced"))?.hint}
            </Text>
          </View>
      ) : null}

      {section === "style" && prefs ? (
          <View style={styles.card}>
            <Text style={styles.hint}>How detailed my replies and briefs are — tap to preview:</Text>
            {STYLE_LEVELS.map((s) => {
              const selected = (prefs.communication_style ?? "balanced") === s.value;
              return (
                <Pressable
                  key={s.value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => void savePref({ communication_style: s.value })}
                  style={({ pressed }) => [
                    {
                      borderRadius: 12,
                      borderWidth: 1.5,
                      borderColor: selected ? palette.brand : palette.surface2,
                      backgroundColor: selected ? palette.surface2 : "transparent",
                      padding: 12,
                      gap: 4,
                    },
                    pressed ? { opacity: 0.8 } : null,
                  ]}
                >
                  <View style={styles.row}>
                    <Text style={[styles.body, { fontWeight: "800", flex: 1 }]}>{s.label}</Text>
                    {selected ? <Ionicons name="checkmark" size={17} color={palette.brandOnTint} /> : null}
                  </View>
                  <Text style={[styles.hint, { lineHeight: 18 }]}>{s.example}</Text>
                </Pressable>
              );
            })}
          </View>
      ) : null}

      {section === "timezone" && prefs ? (
          <View style={styles.card}>
            <Field label="Search timezones" value={tzQuery} onChangeText={setTzQuery} placeholder="Lagos, London, Tokyo…" autoCorrect={false} />
            {TIMEZONE_GROUPS.map((g) => {
              const opts = g.options.filter(
                (o) =>
                  !tzQuery.trim() ||
                  o.label.toLowerCase().includes(tzQuery.trim().toLowerCase()) ||
                  o.value.toLowerCase().includes(tzQuery.trim().toLowerCase()),
              );
              if (opts.length === 0) return null;
              const searching = tzQuery.trim().length > 0;
              const expanded = isTimezoneGroupExpanded(
                g.region,
                tzOpen,
                timezoneRegionFor(prefs.timezone, TIMEZONE_GROUPS),
                searching,
              );
              const selectedHere = g.options.some((o) => o.value === prefs.timezone);
              return (
                <View key={g.region} style={{ gap: 2 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${g.region} timezones${selectedHere ? `, current ${prefs.timezone}` : ""}`}
                    accessibilityState={{ expanded }}
                    onPress={() => setTzOpen((prev) => ({ ...prev, [g.region]: !expanded }))}
                    style={({ pressed }) => [styles.row, { paddingVertical: 7 }, pressed ? { opacity: 0.7 } : null]}
                  >
                    <Text
                      style={[
                        styles.hint,
                        { fontWeight: "800", fontSize: 12, textTransform: "uppercase", letterSpacing: 0.6, flex: 1 },
                      ]}
                    >
                      {g.region}
                    </Text>
                    {!expanded && selectedHere ? (
                      <Text style={[styles.hint, { fontSize: 12 }]}>{prefs.timezone}</Text>
                    ) : null}
                    <Ionicons name={expanded ? "chevron-down" : "chevron-forward"} size={15} color={palette.hint} />
                  </Pressable>
                  {expanded
                    ? opts.map((o) => (
                        <RadioRow
                          key={o.value}
                          label={o.label}
                          meta={o.value !== o.label ? o.value : undefined}
                          selected={prefs.timezone === o.value}
                          onPress={() => void savePref({ timezone: o.value })}
                        />
                      ))
                    : null}
                </View>
              );
            })}
            <Text
              style={[
                styles.hint,
                { fontWeight: "800", fontSize: 12, marginTop: 10, textTransform: "uppercase", letterSpacing: 0.6 },
              ]}
            >
              Custom
            </Text>
            <Field
              label="Custom timezone"
              value={customTz}
              onChangeText={(t) => {
                setCustomTz(t);
                setTzError(null);
              }}
              placeholder="Africa/Lagos"
              autoCorrect={false}
            />
            {tzError ? <Text style={{ color: palette.loss }}>{tzError}</Text> : null}
            <PrimaryButton
              label="Apply custom timezone"
              disabled={!customTz.trim()}
              onPress={() => {
                const v = customTz.trim();
                if (!isValidCustomTimezone(v)) {
                  setTzError("Enter a timezone like Africa/Lagos.");
                  return;
                }
                setTzError(null);
                void savePref({ timezone: v });
              }}
            />
          </View>
      ) : null}

      {section === "memory" && prefs ? (
        <>
          <View style={styles.card}>
            <Text style={styles.hint}>
              When memory is ON, I learn your preferences and interests from our conversations and use them to personalise
              replies. When OFF, I stop saving new memories and stop using saved ones — nothing is deleted until you
              clear it.
            </Text>
            <ToggleRow
              label="Remember preferences"
              value={prefs.memory_enabled ?? true}
              onChange={(v) => void savePref({ memory_enabled: v })}
            />
            <Text style={styles.hint}>Erase everything with /forget in the bot.</Text>
          </View>

          <View style={styles.card}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Privacy policy summary"
              accessibilityState={{ expanded: privacyOpen }}
              onPress={() => setPrivacyOpen((o) => !o)}
              style={({ pressed }) => [styles.row, { paddingVertical: 2 }, pressed ? { opacity: 0.7 } : null]}
            >
              <Ionicons name="lock-closed-outline" size={18} color={palette.brandOnTint} />
              <Text style={[styles.body, { flex: 1, fontWeight: "600" }]}>Privacy Policy (summary)</Text>
              <Ionicons name={privacyOpen ? "chevron-down" : "chevron-forward"} size={16} color={palette.hint} />
            </Pressable>
            {privacyOpen
              ? PRIVACY_LINES.map((line, i) => (
                  <Text key={i} style={styles.hint}>
                    {line}
                  </Text>
                ))
              : null}
          </View>
        </>
      ) : null}

      {section === "merge" ? (
      <View style={styles.card}>
        <GroupLabel>Link an email</GroupLabel>
        {data?.email ? (
          <>
            <View style={[styles.row, { justifyContent: "flex-start" }]}>
              <Ionicons name="checkmark-circle-outline" size={18} color={palette.brandOnTint} />
              <Text style={[styles.body, { flex: 1 }]}>Linked to {data.email}</Text>
            </View>
            <GhostButton
              label={`Unlink ${data.email}`}
              disabled={busy}
              onPress={() =>
                void act(async () => {
                  await api("/api/miniapp/auth/email/unlink", {
                    method: "POST",
                    body: JSON.stringify({ email: data.email }),
                  });
                  await refresh();
                  return "Email unlinked.";
                })
              }
            />
          </>
        ) : (
          <>
            <Field label="Email" value={linkEmail} onChangeText={setLinkEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
            <Field label="Code" value={linkCode} onChangeText={setLinkCode} keyboardType="number-pad" placeholder="6-digit code" />
            <GhostButton label="Send code" onPress={() => void sendOtpTo(linkEmail)} disabled={busy || !linkEmail.includes("@")} />
            {ackCheckbox}
            <PrimaryButton
              label="Link email"
              disabled={busy || !mergeConfirmed || linkCode.trim().length !== 6}
              onPress={() =>
                void act(async () => {
                  if (!mergeConfirmed) {
                    return "Tick “I understand merging is irreversible” to continue.";
                  }
                  let result: EmailLinkResult;
                  try {
                    result = await linkEmailFlow(linkEmail.trim(), linkCode.trim());
                  } catch (e) {
                    if (e instanceof ApiError && e.status === 409) {
                      // The address is an existing app account: reveal
                      // merge-by-email (reusing the email/code entered
                      // above — no duplicate inputs) as the in-place
                      // resolution.
                      setMergeByEmailRevealed(true);
                      // Merge-by-email only renders on a Telegram-linked
                      // account without an email (canMergeWithEmail);
                      // app-only accounts resolve via Merge via Telegram.
                      return canMergeWithEmail(data)
                        ? "That email belongs to another account — use Merge by email below to combine them here."
                        : "That email belongs to another account — sign in with it, then use Merge via Telegram below to combine them here.";
                    }
                    throw e;
                  }
                  if (result.status === "telegram_confirmation_required") {
                    // Email *change* on a Telegram-borne account: parked
                    // until confirmed from that same Telegram account.
                    if (result.deepLink) await Linking.openURL(result.deepLink);
                    return "Confirm the email change in Telegram — opened it for you. The new address applies once you confirm there.";
                  }
                  await refresh();
                  return "Email linked.";
                })
              }
            />
          </>
        )}
        <View style={{ height: 1, backgroundColor: palette.surface2, marginVertical: 6 }} accessibilityElementsHidden />
        {!isMergedAccount(data) ? (
          <Text style={styles.body}>
            If you have two StrideBot accounts (e.g. Telegram + app), merge them into one. The Telegram account survives;
            premium unions. This is permanent.
          </Text>
        ) : null}
        {data ? (
          <View style={[styles.row, { justifyContent: "flex-start" }]}>
            <Ionicons
              name={data.telegram_linked ? "checkmark-circle-outline" : "paper-plane-outline"}
              size={18}
              color={data.telegram_linked ? palette.brandOnTint : palette.hint}
            />
            <Text style={[styles.body, { flex: 1 }, data.telegram_linked ? null : { color: palette.hint }]}>
              {data.telegram_linked ? "Telegram linked" : "Telegram not linked"}
            </Text>
          </View>
        ) : null}
        {data?.email && !isMergedAccount(data) ? ackCheckbox : null}
        {!isMergedAccount(data) ? (
        <GhostButton
          label={busy ? "Working…" : "Merge via Telegram"}
          disabled={busy || !mergeConfirmed}
          onPress={() =>
            void act(async () => {
              if (!mergeConfirmed) {
                return "Tick “I understand merging is irreversible” to continue.";
              }
              const res = await api<{ code: string; deep_link: string }>("/api/miniapp/auth/merge/telegram/request", {
                method: "POST",
                body: "{}",
              });
              await Linking.openURL(res.deep_link);
              const result = await awaitTelegramMerge(res.code, { attempts: 40, intervalMs: 3000 });
              if (result.status === "merged") {
                onAccountChanged?.(); // survivor session adopted (may be the other account)
                return "Accounts merged. You're now on the combined account.";
              }
              if (result.status === "pending") {
                return "Still waiting for Telegram confirmation — check again shortly.";
              }
              return `Merge ${result.status}.`;
            })
          }
        />
        ) : null}
        {mergeByEmailRevealed && canMergeWithEmail(data) ? (
          <>
        <Text style={styles.hint}>Merge the account that owns the email above, using the code entered above.</Text>
        <PrimaryButton
          label="Merge by email"
          disabled={busy || !mergeConfirmed || linkCode.trim().length !== 6 || !linkEmail.includes("@")}
          onPress={() =>
            void act(async () => {
              // Enforce the checkbox in logic too, not only via the
              // disabled attribute (the request body always sends
              // confirm:true, so this tick is the user's consent).
              if (!mergeConfirmed) {
                return "Tick “I understand merging is irreversible” to continue.";
              }
              let res: { token?: string; expires_at?: number };
              try {
                // suppressUnauthorized: a bad OTP must show an error,
                // not bounce the session to sign-in (older backends
                // answer OTP-invalid with 401; newer ones use 422).
                res = await api<{ token?: string; expires_at?: number }>(
                  "/api/miniapp/auth/merge/email",
                  {
                    method: "POST",
                    body: JSON.stringify({ email: linkEmail.trim(), code: linkCode.trim(), confirm: true }),
                  },
                  { suppressUnauthorized: true },
                );
              } catch (e) {
                if (isOtpInvalidError(e)) {
                  throw new ApiError(422, "Invalid or expired code. Request a new code and try again.");
                }
                throw e;
              }
              await adoptGrant(res, "Merged — sign in again to continue.");
              onAccountChanged?.();
              return "Accounts merged.";
            })
          }
        />
          </>
        ) : null}
      </View>
      ) : null}

      {section === "delete" ? (
      <View style={[styles.card, { borderLeftWidth: 3, borderLeftColor: palette.loss }]}>
        <Text style={styles.body}>
          Permanently erase this account and everything stored for it — profile, portfolio, watchlist,
          alerts, tracks, history, memories and premium. This cannot be undone; you can start fresh
          later as a new account.
        </Text>
        {deleteStage.kind === "idle" ? (
          <GhostButton
            danger
            label="Delete my account…"
            disabled={busy}
            onPress={() =>
              void act(async () => {
                const res = await requestAccountDeletion();
                if (res.mode === "telegram") {
                  setDeleteStage({ kind: "telegram", code: res.code, deepLink: res.deep_link });
                  await Linking.openURL(res.deep_link);
                  const poll = await awaitAccountDeletion(res.code, { attempts: 40, intervalMs: 3000 });
                  if (poll.status === "deleted") {
                    await finishDeletion();
                    return "Account deleted.";
                  }
                  if (poll.status === "pending") {
                    return "Still waiting for Telegram confirmation — finish it there, then check again below.";
                  }
                  setDeleteStage({ kind: "idle" });
                  return `Deletion ${poll.status} — your account was not deleted.`;
                }
                if (res.mode === "email") {
                  setDeleteStage({ kind: "email", email: res.email });
                  return `Code sent to ${res.email}. Enter it below — deleting is permanent.`;
                }
                setDeleteStage({ kind: "session", providers: res.providers });
                return res.providers.length > 0
                  ? "Re-authenticate below to confirm. Deleting is permanent."
                  : "Tap below to confirm. Deleting is permanent.";
              })
            }
          />
        ) : null}
        {deleteStage.kind === "telegram" ? (
          <>
            <Text style={styles.hint}>
              Confirm the deletion in the Telegram chat we just opened, then check again.
            </Text>
            <GhostButton label="Open Telegram again" disabled={busy} onPress={() => void Linking.openURL(deleteStage.deepLink)} />
            <PrimaryButton
              label={busy ? "Waiting…" : "Check deletion status"}
              disabled={busy}
              onPress={() => void checkTelegramDeletion(deleteStage.code)}
            />
            <GhostButton label="Cancel" disabled={busy} onPress={() => setDeleteStage({ kind: "idle" })} />
          </>
        ) : null}
        {deleteStage.kind === "email" ? (
          <>
            <Field
              label={`Code sent to ${deleteStage.email}`}
              value={deleteCode}
              onChangeText={setDeleteCode}
              keyboardType="number-pad"
              placeholder="6-digit code"
            />
            <PrimaryButton
              danger
              label={busy ? "Deleting…" : "Delete account permanently"}
              disabled={busy || deleteCode.trim().length !== 6}
              onPress={() =>
                void act(async () => {
                  await deleteAccountWithEmail(deleteCode.trim());
                  await finishDeletion();
                  return "Account deleted.";
                })
              }
            />
            <GhostButton label="Cancel" disabled={busy} onPress={() => setDeleteStage({ kind: "idle" })} />
          </>
        ) : null}
        {deleteStage.kind === "session" ? (
          <>
            {deleteStage.providers.includes("apple") ? (
              <>
                <Text style={styles.hint}>
                  This account signs in with Apple, so deletion requires a fresh Apple
                  re-authentication — your signed-in session alone is not enough.
                </Text>
                <PrimaryButton
                  danger
                  label={busy ? "Deleting…" : "Re-authenticate with Apple to delete"}
                  disabled={busy}
                  onPress={() =>
                    void act(async () => {
                      const proof = await getFreshAppleIdentityToken();
                      await deleteAccountWithSession({ provider: "apple", ...proof });
                      await finishDeletion();
                      return "Account deleted.";
                    })
                  }
                />
              </>
            ) : deleteStage.providers.length > 0 ? (
              <Text style={styles.hint}>
                This account is linked to {deleteStage.providers.join(", ")} — re-authenticate with
                that provider to delete it. (Re-authentication for this provider is not available in
                this build yet; link an email above, or delete from a build that supports it.)
              </Text>
            ) : (
              <>
                <Text style={styles.hint}>No email is linked to this account, so your signed-in session confirms it.</Text>
                <PrimaryButton
                  danger
                  label={busy ? "Deleting…" : "Delete account permanently"}
                  disabled={busy}
                  onPress={() =>
                    void act(async () => {
                      await deleteAccountWithSession();
                      await finishDeletion();
                      return "Account deleted.";
                    })
                  }
                />
              </>
            )}
            <GhostButton label="Cancel" disabled={busy} onPress={() => setDeleteStage({ kind: "idle" })} />
          </>
        ) : null}
      </View>
      ) : null}

      </View>
      </FadeIn>

      {section === "home" ? (
      <>
      <GhostButton
        label="Sign out"
        disabled={busy}
        onPress={() =>
          void act(async () => {
            // Detach this installation's push token while the session is
            // still live (best-effort; the token re-attaches on the next
            // sign-in regardless).
            await unregisterCurrentPush();
            await signOut();
            onSignedOut();
            return "Signed out.";
          })
        }
      />
      <Text style={[styles.hint, { textAlign: "center" }]}>Full control also lives in the bot — /settings.</Text>
      <Text style={[styles.hint, { textAlign: "center" }]}>
        StrideBot {appUpdate?.nativeAppVersion ?? Constants.expoConfig?.version ?? ""} · build{" "}
        {appUpdate?.currentVersionCode ?? "—"}
      </Text>
      </>
      ) : null}
    </ScreenScroll>
  );
}
