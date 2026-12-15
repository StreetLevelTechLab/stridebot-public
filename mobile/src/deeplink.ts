// Deep-link routing (spec §5/Phase 5): `stridebot://` URLs map to
// shell routes. Push notifications (Phase 7) will carry the same
// routes in their payload — this parser is the single place that
// turns a route string into navigation state, so push handling is
// "parse + apply" with no new surface to secure.

export type AppScreen = "home" | "insights" | "portfolio" | "leaderboard" | "settings";

export type DeepLinkRoute =
  | { mode: "chat"; prefill?: string }
  | { mode: "app"; screen: AppScreen };

export const APP_SCREENS: AppScreen[] = ["home", "insights", "portfolio", "leaderboard", "settings"];

/**
 * App-screen route for a raw path segment. "inbox" is the legacy
 * alias: the Inbox tab/screen was removed (device report: tapping
 * an inbox message marked it read and dropped it from the chat
 * scheduled-delivery strip), so old links and push routes to it
 * land in chat, where pending deliveries surface (status strip /
 * pull panel). Unknown screens fall back to home.
 */
function appScreenRoute(screenRaw: string): DeepLinkRoute {
  if (screenRaw === "inbox") return { mode: "chat" };
  const screen = (APP_SCREENS as string[]).includes(screenRaw) ? (screenRaw as AppScreen) : "home";
  return { mode: "app", screen };
}

// Prefill is draft-only (never auto-sent), but an unbounded crafted
// ?message= must not stuff an arbitrarily large string into the
// composer — clamp to the chat endpoint's own 4000-char limit.
const MAX_PREFILL_CHARS = 4000;
function clampPrefill(raw: string | null): string | undefined {
  if (!raw) return undefined;
  return raw.length > MAX_PREFILL_CHARS ? raw.slice(0, MAX_PREFILL_CHARS) : raw;
}

export function parseDeepLink(raw: string | null | undefined): DeepLinkRoute | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // https universal links take the same routes by path (verified
  // app links via assetlinks/AASA land in Phase 8; on the web export
  // this is what lets a plain navigation deep-link into a screen).
  if (url.protocol === "http:" || url.protocol === "https:") {
    const segments = url.pathname.split("/").map((s) => s.toLowerCase()).filter(Boolean);
    if (segments[0] === "chat") {
      const prefill = clampPrefill(url.searchParams.get("message"));
      return prefill ? { mode: "chat", prefill } : { mode: "chat" };
    }
    if (segments[0] === "app") {
      return appScreenRoute(segments[1] ?? "home");
    }
    return null;
  }
  if (url.protocol !== "stridebot:") return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").map((s) => s.toLowerCase()).filter(Boolean);

  if (host === "chat") {
    const prefill = clampPrefill(url.searchParams.get("message"));
    return prefill ? { mode: "chat", prefill } : { mode: "chat" };
  }
  if (host === "app") {
    return appScreenRoute(segments[0] ?? "home");
  }
  // stridebot:///chat style (empty host, path carries the route)
  if (host === "" && segments[0] === "chat") {
    const prefill = clampPrefill(url.searchParams.get("message"));
    return prefill ? { mode: "chat", prefill } : { mode: "chat" };
  }
  if (host === "" && segments[0] === "app") {
    return appScreenRoute(segments[1] ?? "home");
  }
  return null;
}

/**
 * Route for a tapped push notification (Phase 7). The Go sender puts a
 * `stridebot://` route in the payload's data.route; anything else —
 * missing, malformed, or a foreign scheme smuggled into the payload —
 * lands in chat (where scheduled deliveries surface via the status
 * strip / pull panel), never on an arbitrary screen. Pure (unit
 * tested); the expo-notifications wiring lives in push.ts/App.tsx.
 */
export function routeFromNotificationData(data: unknown): DeepLinkRoute {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["route", "url"]) {
      const raw = record[key];
      if (typeof raw === "string" && raw) {
        const route = parseDeepLink(raw);
        if (route) return route;
      }
    }
  }
  return { mode: "chat" };
}

