# StrideBot mobile (Expo)

Standalone Expo / React Native app for StrideBot (chat-app Phase 5).
The web Mini App in the repo root remains the Telegram WebApp build;
this app is the native shell with a Chat | App toggle.

## Layout

- `App.tsx` — session gate, header toggle, mode/screen shell, deep links
- `src/screens/` — Chat (streaming SSE, slash palette,
  inline markdown, tables/code/buttons blocks — no cards or
  quick-action chips in chat by design), Auth (email OTP +
  Continue-with-Telegram), AppHome (hero/market/watchlist/movers cards),
  Insights (scope + shuffle cards), Portfolio/Wallet (subtabs, forms,
  summary/holding/goal cards), Leaderboard/Boards (prediction voting +
  leaderboard cards), Settings (theme, preference cards, email
  link/unlink, Telegram link, account merge)
- `src/chatStream.ts` — SSE-over-POST transport (fetch reader primary,
  same-response whole-text fallback; AbortSignal for cancel/timeout)
- `src/store.tsx` — shell state: mode/screen/draft/scroll/theme,
  persisted across switches and restarts (AsyncStorage)
- `src/deeplink.ts` — `stridebot://chat`, `stridebot://app/<screen>`,
  `stridebot://chat?message=…` routing (push payloads reuse this in Phase 7)
- Shared contract: `../packages/contract` (`@stridebot/contract`) —
  zod schemas, API types, session/API cores, SSE parser, palette tokens.
  Both surfaces consume it from source (Vite alias on web, Metro
  `resolveRequest` alias here).

## Run

```bash
npm ci
EXPO_PUBLIC_API_BASE_URL=https://stridebot.onrender.com npx expo start
```

`EXPO_PUBLIC_API_BASE_URL` (or `expo.extra.apiBaseUrl` in app.json) must
point at the bot origin for native builds. A stable per-install app
UUID is generated on first launch and used for sign-in/link calls.

## Verify

```bash
npm run typecheck
npm test
npx expo export --platform android   # full Metro bundle
```

## Runtime check (web export + real backend)

Exercises sign-in, streamed chat (table + buttons), toggle state
preservation, button navigation, and https deep links end to end:

```bash
# 1. Backend smoke server (StrideBot repo; faked OTP + chat producer,
#    everything else production code):
python scripts/phase5_smoke_server.py --port 8765   # in ~/StrideBot

# 2. Export the web bundle against it and serve with SPA fallback:
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:8765 npx expo export --platform web --output-dir dist-web
node e2e/serve.mjs dist-web 4173

# 3. Drive it:
npx playwright test --config playwright.config.ts
```

Native device/emulator runtime (Expo Go / dev build) is not covered
by this harness — no emulator is required for the web-export path,
but on-device behavior (SecureStore keychain, true `stridebot://`
links) still warrants a manual pass before store submission.

## Known v1 limits (tracked in the backend repo's plan)

- Session tokens last ~1h; on expiry the app returns to sign-in
  (no refresh-grant endpoint yet).
- Social sign-in buttons land with store submission (Phase 8);
  email OTP + Telegram linking work today.
- Prediction lives in the Telegram channel post and (as before) the
  App-mode Boards card — deliberately no prediction surface in chat.
- Push notifications are Phase 7; deep-link routes already parse.
