// Slash-command palette for the chat input. At runtime the palette
// is fed by GET /api/miniapp/commands — the server catalog derived
// from bot.catalog.commands.COMMAND_CATALOG, filtered per
// session tier in Telegram parity (free sessions only receive free
// commands; premium ones are omitted, and manually typed premium
// commands still get the server's upsell reply on send). The
// static list below is only the offline/old-backend fallback —
// typed commands still work for anything not listed (the palette
// is discovery, not a whitelist). Static suggestion chips were
// removed after on-device feedback (cluttered the composer).

export interface CommandSuggestion {
  command: string;
  label: string;
  /** Premium-tier command on a free account: shown locked in the
   * palette; sending it gets the server's upsell reply. */
  locked?: boolean;
}

export const COMMAND_SUGGESTIONS: CommandSuggestion[] = [
  // Command words are real Telegram commands (bot/lifecycle/commands.py):
  // /crypto and /watch — there is no /price or /watchlist command.
  { command: "/crypto BTC", label: "Price of BTC" },
  { command: "/track ", label: "Track a topic…" },
  { command: "/watch list", label: "My watchlist" },
  { command: "/portfolio", label: "My portfolio" },
  { command: "/news", label: "Latest headlines" },
  { command: "/alert ", label: "Set an alert…" },
  { command: "/help", label: "Bot help" },
];

/**
 * Enter-key completion (OpenCode-style): when the draft is still a
 * bare command prefix (leading `/`, no space yet), Enter inserts
 * the first palette match instead of sending the fragment.
 * Returns the text to insert, or null when Enter should send.
 */
export function pickCommandCompletion(
  draft: string,
  suggestions: readonly CommandSuggestion[] = COMMAND_SUGGESTIONS,
): string | null {
  if (!draft.startsWith("/") || draft.includes(" ")) return null;
  const first = filterCommands(draft, suggestions)[0];
  if (!first) return null;
  return first.command.endsWith(" ") ? first.command : `${first.command} `;
}

/** Suggestions for a draft starting with "/" (prefix match on the command word). */
export function filterCommands(
  draft: string,
  suggestions: readonly CommandSuggestion[] = COMMAND_SUGGESTIONS,
): CommandSuggestion[] {
  if (!draft.startsWith("/")) return [];
  const needle = draft.slice(1).split(/\s/)[0].toLowerCase();
  if (!needle) return [...suggestions];
  return suggestions.filter((s) => s.command.slice(1).split(/\s/)[0].toLowerCase().startsWith(needle));
}

