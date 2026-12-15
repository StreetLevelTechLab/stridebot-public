import { friendlyErrorMessage } from "@stridebot/contract/api";
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  awaitTelegramLink,
  isAppleSignInAvailable,
  requestEmailOtp,
  signInWithApple,
  startTelegramLink,
  verifyEmailOtp,
} from "../auth";
import { ErrorBox, Field, GhostButton, PrimaryButton, ScreenScroll, useStyles } from "../components";
import { hapticError } from "../haptics";

export function AuthScreen({ onAuthed }: { onAuthed: () => void }) {
  const styles = useStyles();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [appleAvailable, setAppleAvailable] = useState(false);

  // Sign in with Apple only renders where it can run (iOS + available);
  // it is the store-required option whenever social sign-in is offered.
  useEffect(() => {
    let alive = true;
    void isAppleSignInAvailable().then((ok) => {
      if (alive) setAppleAvailable(ok);
    });
    return () => {
      alive = false;
    };
  }, []);

  async function viaApple() {
    setBusy(true);
    setError(null);
    try {
      await signInWithApple();
      onAuthed();
    } catch (e) {
      const code = (e as { code?: string } | null)?.code ?? "";
      const message = e instanceof Error ? e.message : "";
      // A cancelled Apple sheet is not an error worth surfacing.
      if (code !== "ERR_REQUEST_CANCELED" && !/cancel/i.test(code + message)) {
        setError(friendlyErrorMessage(e) || "Apple sign-in failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendCode() {
    setBusy(true);
    setError(null);
    try {
      await requestEmailOtp(email.trim());
      setStep("code");
      setNotice(`Code sent to ${email.trim()}. It expires in 10 minutes.`);
    } catch (e) {
      hapticError();
      setError(e instanceof Error ? friendlyErrorMessage(e) : "Couldn't send the code.");
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      await verifyEmailOtp(email.trim(), code.trim());
      onAuthed();
    } catch (e) {
      hapticError();
      setError(e instanceof Error ? friendlyErrorMessage(e) : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  async function viaTelegram() {
    setBusy(true);
    setError(null);
    setNotice("Opening Telegram to confirm… waiting for confirmation.");
    try {
      const codeValue = await startTelegramLink();
      const result = await awaitTelegramLink(codeValue, {
        onTick: (p) => {
          if (p.status === "linked") onAuthed();
          else if (p.status === "merge_required")
            setError("This device is already linked to another account. Sign in with email, then merge from Settings.");
          else if (p.status === "expired" || p.status === "cancelled")
            setError(`Link ${p.status}. Tap Continue with Telegram to try again.`);
        },
      });
      if (result.status === "linked") onAuthed();
      else if (result.status === "pending") {
        setNotice("Still waiting for Telegram confirmation. Finish it there, then tap Continue with Telegram again.");
      }
    } catch (e) {
      setError(e instanceof Error ? friendlyErrorMessage(e) : "Telegram linking failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScreenScroll>
      <View style={{ marginTop: 32 }}>
        <Text style={styles.title}>Welcome to StrideBot</Text>
        <Text style={styles.hint}>Chat with the bot and manage your account — premium, watchlist and history carry over.</Text>
      </View>

      {error ? <ErrorBox message={error} /> : null}
      {notice ? <Text style={styles.hint}>{notice}</Text> : null}

      {step === "email" ? (
        <>
          <Field
            testID="email-input"
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="you@example.com"
          />
          <PrimaryButton testID="send-code-button" label={busy ? "Sending…" : "Send sign-in code"} onPress={() => void sendCode()} disabled={busy || !email.includes("@")} />
        </>
      ) : (
        <>
          <Field testID="otp-input" label={`Code sent to ${email.trim()}`} value={code} onChangeText={setCode} keyboardType="number-pad" placeholder="6-digit code" />
          <PrimaryButton testID="verify-button" label={busy ? "Signing in…" : "Verify & sign in"} onPress={() => void verify()} disabled={busy || code.trim().length !== 6} />
          <GhostButton
            label="Use a different email"
            onPress={() => {
              setStep("email");
              setCode("");
              setError(null);
            }}
          />
        </>
      )}

      <Text style={styles.hint}>— or —</Text>
      {appleAvailable ? (
        <GhostButton label={busy ? "Signing in…" : "Continue with Apple"} onPress={() => void viaApple()} disabled={busy} />
      ) : null}
      <GhostButton label={busy ? "Waiting for Telegram…" : "Continue with Telegram"} onPress={() => void viaTelegram()} disabled={busy} />
      <Text style={styles.hint}>
        Already have a Telegram account with premium? Continuing with Telegram signs you in as that account.
      </Text>
    </ScreenScroll>
  );
}
