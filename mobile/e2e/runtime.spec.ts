// Runtime verification: the exported Expo web bundle driven against
// the real backend (smoke server with faked OTP delivery + chat
// producer). Covers email-OTP sign-in, a streamed chat turn rendering
// table + buttons, Chat|App toggle state preservation, button-driven
// navigation, and https deep-link routing after reload.

import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";

const OTP_FILE = process.env.SMOKE_OTP_FILE || "/tmp/opencode/phase5-smoke/otp.jsonl";
// Unique per sign-in: the backend's 60s OTP cooldown would 429 a
// second request for the same address across tests.
const freshEmail = () => `runtime-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

async function readLatestOtp(email: string): Promise<string> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(OTP_FILE)) {
      const lines = readFileSync(OTP_FILE, "utf8").trim().split("\n").filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        const row = JSON.parse(lines[i]) as { email: string; code: string };
        if (row.email === email) return row.code;
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no OTP captured for ${email} in ${OTP_FILE}`);
}

async function signInWithEmail(page: Page): Promise<void> {
  const email = freshEmail();
  await page.goto("/");
  await expect(page.getByText("Welcome to StrideBot")).toBeVisible();
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByText("Send sign-in code").click();
  const code = await readLatestOtp(email);
  await page.getByPlaceholder("6-digit code").fill(code);
  await page.getByText("Verify & sign in").click();
  // Shell mounts in Chat mode with the toggle visible.
  await expect(page.getByText("Chat", { exact: true })).toBeVisible();
  await expect(page.getByText("App", { exact: true })).toBeVisible();
  await expect(page.getByText("Ask about markets")).toBeVisible();
}

test("email OTP sign-in → streamed chat (table + buttons) → toggle preserves draft", async ({ page }) => {
  await signInWithEmail(page);

  // No quick-action chips / cards in chat (product decision): the
  // idle composer is clean — only the message input.
  await expect(page.getByText("My tracks")).toHaveCount(0);
  await expect(page.getByText("My alerts")).toHaveCount(0);
  await expect(page.getByText(/predict/i)).toHaveCount(0);

  // Draft preservation across mode switches.
  const input = page.getByPlaceholder("Message StrideBot…");
  await input.fill("draft-preservation-check");
  await page.getByText("App", { exact: true }).click();
  await expect(page.getByText("Watchlist").first()).toBeVisible({ timeout: 15_000 });

  // App-mode card parity: Boards prediction card (not posted in the
  // smoke DB -> posted-gate copy) and Insights scope segmented.
  await page.getByText("Ranks", { exact: true }).click();
  await expect(page.getByText("Today's prediction", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/hasn't been posted/)).toBeVisible();
  await page.getByText("Insights", { exact: true }).click();
  await expect(page.getByText("For You")).toBeVisible({ timeout: 15_000 });
  await page.getByText("Chat", { exact: true }).click();
  await expect(input).toHaveValue("draft-preservation-check");

  // Streamed turn: interim text first, then the table + buttons.
  await input.fill("Show me today's snapshot");
  await page.getByText("↑").click();
  await expect(page.getByText(/Here is today's snapshot/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("$97,120")).toBeVisible({ timeout: 20_000 });
  // Inline markdown renders as styled spans — no raw ** anywhere.
  await expect(page.getByText(/\*\*/)).toHaveCount(0);
  // Exact + first: mounted-but-hidden App screens also contain "Settings"
  // (the chat quick-action button is first in DOM order in chat mode).
  await expect(page.getByText("Settings", { exact: true }).first()).toBeVisible({ timeout: 20_000 });

  // The Settings quick-action navigates chat → App → Settings.
  await page.getByText("Settings", { exact: true }).first().click();
  await expect(page.getByText("Merge accounts")).toBeVisible({ timeout: 15_000 });

  // Back in chat the conversation is still there.
  await page.getByText("Chat", { exact: true }).click();
  await expect(page.getByText("$97,120")).toBeVisible();
});

test("sign-out returns to the welcome screen and stays signed out after reload", async ({ page }) => {
  await signInWithEmail(page);
  await page.getByText("App", { exact: true }).click();
  await page.getByText("Settings", { exact: true }).click();
  await expect(page.getByText("Merge accounts")).toBeVisible({ timeout: 15_000 });
  await page.getByText("Sign out").click();
  await expect(page.getByText("Welcome to StrideBot")).toBeVisible({ timeout: 15_000 });
  // Local grant cleared (and server token revoked by the logout call):
  // a reload must not resurrect the shell.
  await page.reload();
  await expect(page.getByText("Welcome to StrideBot")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByPlaceholder("Message StrideBot…")).toHaveCount(0);
});

test("chat deep-link prefill fills the draft WITHOUT sending", async ({ page }) => {
  await signInWithEmail(page);
  await page.goto("/chat?message=Prefill+must+not+send");
  // Draft-only: the text lands in the input; no bubble is sent and no
  // assistant turn happens (security: crafted links must not be able
  // to make the bot execute text as the user).
  await expect(page.getByPlaceholder("Message StrideBot…")).toHaveValue("Prefill must not send", { timeout: 20_000 });
  await page.waitForTimeout(1500);
  // No user bubble with that text (bubbles render as divs; the input is
  // a textarea) and no assistant turn was triggered.
  await expect(page.locator('div:text-is("Prefill must not send")')).toHaveCount(0);
  await expect(page.getByText(/Here is today's snapshot/)).toHaveCount(0);
});

test("https deep link routes to a screen after reload (session persisted)", async ({ page }) => {
  await signInWithEmail(page);
  await page.goto("/app/portfolio");
  // Wallet screen (web parity): subtab + either the premium-locked
  // card (fresh free account) or the Summary card.
  await expect(page.getByText("Wallet")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Premium feature|Summary/).first()).toBeVisible({ timeout: 15_000 });
});
