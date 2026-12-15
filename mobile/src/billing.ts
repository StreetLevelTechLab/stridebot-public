// Store billing (Phase 8): Apple IAP / Google Play purchase + restore.
//
// The native module is loaded lazily (expo-iap: the Expo-native OpenIAP wrapper) and every entry point fails soft:
// in Expo Go, on web, or without store configuration the helpers report
// "unavailable" and the UI falls back to managing premium in the
// Telegram bot. The backend verifies every receipt/token server-side
// (bot/webhook/billing.py) before granting — the client never asserts
// entitlement on its own word. Product id must match the store console
// product and the backend's APPLE_IAP_PRODUCT_ID / GOOGLE_PLAY_PRODUCT_ID.

import { Platform } from "react-native";
import { api } from "./api";

export const PREMIUM_PRODUCT_ID = "stridebot_premium_monthly";

export interface BillingProduct {
  id: string;
  title: string;
  displayPrice: string;
}

export interface BillingResult {
  plan: string;
  expires_at: string;
}

interface SubProductLike {
  id: string;
  title?: string;
  displayPrice?: string;
  subscriptionOffers?: ({ offerToken?: string | null } | null)[] | null;
}

interface PurchaseLike {
  productId?: string;
  purchaseToken?: string | null;
}

export function buildAppleVerifyBody(receipt: string): { receipt: string } {
  return { receipt };
}

export function buildGoogleVerifyBody(purchaseToken: string): { purchase_token: string } {
  return { purchase_token: purchaseToken };
}

type IapModule = typeof import("expo-iap");

let modulePromise: Promise<IapModule | null> | null = null;
let connectPromise: Promise<unknown> | null = null;
let purchaseInFlight = false;

async function inExpoGo(): Promise<boolean> {
  try {
    const Constants = (await import("expo-constants")).default;
    return Constants?.appOwnership === "expo";
  } catch {
    return false;
  }
}

async function loadIap(): Promise<IapModule | null> {
  if (Platform.OS === "web") return null;
  // Expo Go has no store native modules; importing expo-iap there is
  // at best useless and at worst the crash seen on device. Checked on
  // every call (cheap after first load) so the guard can't be bypassed
  // by an earlier cached import. Dev/real builds report appOwnership
  // 'standalone'/'bare' and proceed.
  if (await inExpoGo()) return null;
  modulePromise ??= import("expo-iap").catch(() => null);
  return modulePromise;
}

async function ensureConnected(IAP: IapModule): Promise<boolean> {
  connectPromise ??= IAP.initConnection();
  return Boolean(await connectPromise);
}

/** True when the store connection works on this device/build. */
export async function isBillingAvailable(): Promise<boolean> {
  const IAP = await loadIap();
  if (!IAP) return false;
  try {
    return await ensureConnected(IAP);
  } catch {
    return false;
  }
}

async function fetchSubscriptionProduct(IAP: IapModule): Promise<SubProductLike | null> {
  await ensureConnected(IAP);
  const result = (await IAP.fetchProducts({
    skus: [PREMIUM_PRODUCT_ID],
    type: "subs",
  })) as unknown as SubProductLike[] | null;
  if (!result?.length) return null;
  return result.find((p) => p.id === PREMIUM_PRODUCT_ID) ?? result[0];
}

/** The premium product as the store presents it (price/title), or null. */
export async function fetchPremiumProduct(): Promise<BillingProduct | null> {
  const IAP = await loadIap();
  if (!IAP) return null;
  try {
    const product = await fetchSubscriptionProduct(IAP);
    if (!product) return null;
    return {
      id: product.id,
      title: product.title ?? "",
      displayPrice: product.displayPrice ?? "",
    };
  } catch {
    return null;
  }
}

async function verifyPurchase(IAP: IapModule, purchase: PurchaseLike): Promise<BillingResult> {
  if (purchase.productId !== PREMIUM_PRODUCT_ID) {
    throw new Error("Unexpected product purchase.");
  }
  if (Platform.OS === "ios") {
    // Base64 app receipt for the backend's verifyReceipt check.
    const receipt = await IAP.getReceiptDataIOS();
    if (!receipt) throw new Error("Couldn't read the App Store receipt. Try Restore purchases.");
    return api<BillingResult>("/api/miniapp/billing/apple/verify", {
      method: "POST",
      body: JSON.stringify(buildAppleVerifyBody(receipt)),
    });
  }
  const token = purchase.purchaseToken;
  if (!token) throw new Error("Couldn't read the Play purchase token. Try Restore purchases.");
  return api<BillingResult>("/api/miniapp/billing/google/verify", {
    method: "POST",
    body: JSON.stringify(buildGoogleVerifyBody(token)),
  });
}

/**
 * Buy the premium subscription. Resolves only after the backend
 * verified the purchase and granted premium; the store transaction is
 * finished afterwards. Rejects on cancel/error/timeout with a message
 * the UI can show as-is (a charged-but-unverified purchase is recoverable
 * via restorePurchases, whose error copy says so).
 */
export async function purchasePremium(): Promise<BillingResult> {
  const IAP = await loadIap();
  if (!IAP) throw new Error("In-app purchases aren't available on this device.");
  if (purchaseInFlight) throw new Error("A purchase is already in progress.");
  purchaseInFlight = true;
  try {
    await ensureConnected(IAP);
    let offerToken: string | undefined;
    if (Platform.OS === "android") {
      const product = await fetchSubscriptionProduct(IAP);
      const offer = product?.subscriptionOffers?.find((o) => o?.offerToken);
      offerToken = offer?.offerToken ?? undefined;
      if (!offerToken) {
        throw new Error("No subscription offer is available for your account yet.");
      }
    }
    return await new Promise<BillingResult>((resolve, reject) => {
      let settled = false;
      const subs: { remove: () => void }[] = [];
      const timer = setTimeout(() => {
        fail(new Error("Purchase timed out. If you were charged, tap Restore purchases."));
      }, 180_000);
      const cleanup = () => {
        clearTimeout(timer);
        for (const sub of subs) sub.remove();
      };
      const succeed = (result: BillingResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };
      const fail = (e: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(e instanceof Error ? e : new Error("Purchase failed."));
      };
      subs.push(
        IAP.purchaseUpdatedListener(async (purchase) => {
          try {
            const result = await verifyPurchase(IAP, purchase as PurchaseLike);
            // The grant already landed server-side: finishing the
            // transaction is housekeeping (a raced restore may have
            // finished it first), so its failure must not turn a
            // successful purchase into an error.
            try {
              await IAP.finishTransaction({ purchase, isConsumable: false });
            } catch {
              // Already finished / store hiccup — premium is granted.
            }
            succeed(result);
          } catch (e) {
            fail(e);
          }
        }),
      );
      subs.push(
        IAP.purchaseErrorListener((e: { message?: string }) => {
          fail(new Error(e.message || "Purchase failed."));
        }),
      );
      const request = {
        request: {
          apple: { sku: PREMIUM_PRODUCT_ID },
          google: {
            skus: [PREMIUM_PRODUCT_ID],
            subscriptionOffers: offerToken ? [{ sku: PREMIUM_PRODUCT_ID, offerToken }] : undefined,
          },
        },
        type: "subs",
      } as Parameters<IapModule["requestPurchase"]>[0];
      void IAP.requestPurchase(request).catch((e: unknown) => {
        fail(e instanceof Error ? e : new Error("Purchase failed."));
      });
    });
  } finally {
    purchaseInFlight = false;
  }
}

/**
 * Re-verify previously purchased subscriptions server-side (covers
 * reinstalls and charged-but-unverified purchases). Returns the last
 * verified grant, or null when nothing restorable verified.
 */
export async function restorePurchases(): Promise<BillingResult | null> {
  const IAP = await loadIap();
  if (!IAP) return null;
  await ensureConnected(IAP);
  const purchases = (await IAP.getAvailablePurchases()) as unknown as PurchaseLike[];
  let restored: BillingResult | null = null;
  for (const purchase of purchases ?? []) {
    if (purchase.productId !== PREMIUM_PRODUCT_ID) continue;
    try {
      restored = await verifyPurchase(IAP, purchase);
    } catch {
      // One stale/expired entry must not block the others.
    }
  }
  return restored;
}
