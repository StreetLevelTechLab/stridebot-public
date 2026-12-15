import type { ComponentProps } from "react";
import type { Ionicons } from "@expo/vector-icons";
import type { AppScreen } from "./deeplink";

export type IoniconName = ComponentProps<typeof Ionicons>["name"];

/**
 * Bottom dock tab configuration (web Mini App parity: the web dock is
 * icon+label with "Wallet"/"Boards" naming — mobile matches those
 * labels instead of its older Portfolio/Ranks text). Icon names are
 * Ionicons glyphs (outline = inactive, filled = active).
 *
 * No Inbox tab (device report): tapping an inbox message marked it
 * read, which dropped it from the chat scheduled-delivery strip.
 * Scheduled deliveries surface in chat only (status strip + pull
 * panel); unread counts still come from the same inbox API.
 */
export interface DockTab {
  screen: AppScreen;
  label: string;
  icon: IoniconName;
  iconActive: IoniconName;
}

export const DOCK_TABS: DockTab[] = [
  { screen: "home", label: "Home", icon: "home-outline", iconActive: "home" },
  { screen: "insights", label: "Insights", icon: "bulb-outline", iconActive: "bulb" },
  { screen: "portfolio", label: "Wallet", icon: "wallet-outline", iconActive: "wallet" },
  { screen: "leaderboard", label: "Boards", icon: "trophy-outline", iconActive: "trophy" },
  { screen: "settings", label: "Settings", icon: "settings-outline", iconActive: "settings" },
];
