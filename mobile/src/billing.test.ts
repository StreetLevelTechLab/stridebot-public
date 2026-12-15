import { beforeEach, describe, expect, it, vi } from "vitest";

const apiCalls: { path: string; body?: string }[] = [];
const store = vi.hoisted(() => ({
  platformOS: { current: "ios" },
  ownership: { current: "standalone" as string | null },
  initConnection: vi.fn(async () => true),
  fetchProducts: vi.fn(async (..._args: unknown[]): Promise<unknown> => [
    { id: "stridebot_premium_monthly", title: "Premium", displayPrice: "$4.99" },
  ]),
  requestPurchase: vi.fn(async (..._args: unknown[]) => ({})),
  finishTransaction: vi.fn(async (..._args: unknown[]) => ({})),
  getAvailablePurchases: vi.fn(async (): Promise<unknown> => []),
  getReceiptDataIOS: vi.fn(async () => "receipt-b64"),
  updatedCbs: [] as ((p: unknown) => void)[],
  errorCbs: [] as ((e: { message?: string }) => void)[],
  subs: [] as { remove: ReturnType<typeof vi.fn> }[],
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return store.platformOS.current;
    },
  },
}));
vi.mock("./api", () => ({
  api: vi.fn(async (path: string, init?: { body?: string }) => {
    apiCalls.push({ path, body: init?.body });
    return { plan: "monthly", expires_at: "2027-01-01T00:00:00.000Z" };
  }),
}));
vi.mock("expo-constants", () => ({
  default: {
    get appOwnership() {
      return store.ownership.current;
    },
  },
}));
vi.mock("expo-iap", () => ({
  initConnection: store.initConnection,
  fetchProducts: store.fetchProducts,
  requestPurchase: store.requestPurchase,
  finishTransaction: store.finishTransaction,
  getAvailablePurchases: store.getAvailablePurchases,
  getReceiptDataIOS: store.getReceiptDataIOS,
  purchaseUpdatedListener: (cb: (p: unknown) => void) => {
    store.updatedCbs.push(cb);
    const sub = { remove: vi.fn() };
    store.subs.push(sub);
    return sub;
  },
  purchaseErrorListener: (cb: (e: { message?: string }) => void) => {
    store.errorCbs.push(cb);
    const sub = { remove: vi.fn() };
    store.subs.push(sub);
    return sub;
  },
}));

import {
  buildAppleVerifyBody,
  buildGoogleVerifyBody,
  fetchPremiumProduct,
  isBillingAvailable,
  PREMIUM_PRODUCT_ID,
  purchasePremium,
  restorePurchases,
} from "./billing";
import { api } from "./api";

beforeEach(() => {
  apiCalls.length = 0;
  store.updatedCbs.length = 0;
  store.errorCbs.length = 0;
  store.subs.length = 0;
  store.platformOS.current = "ios";
  store.ownership.current = "standalone";
  vi.clearAllMocks();
  store.initConnection.mockResolvedValue(true);
  store.fetchProducts.mockResolvedValue([
    { id: "stridebot_premium_monthly", title: "Premium", displayPrice: "$4.99" },
  ]);
  store.requestPurchase.mockResolvedValue({});
  store.finishTransaction.mockResolvedValue({});
  store.getAvailablePurchases.mockResolvedValue([]);
  store.getReceiptDataIOS.mockResolvedValue("receipt-b64");
  // NOTE: no mockResolvedValue on api() here — the factory implementation
  // records calls and returns the grant shape; overriding it would
  // silently bypass the recorder the assertions read.
});

describe("payload builders", () => {
  it("shape the verify bodies and pin the product id", () => {
    expect(PREMIUM_PRODUCT_ID).toBe("stridebot_premium_monthly");
    expect(buildAppleVerifyBody("rec")).toEqual({ receipt: "rec" });
    expect(buildGoogleVerifyBody("tok")).toEqual({ purchase_token: "tok" });
  });
});

describe("availability + product fetch", () => {
  it("false inside Expo Go without importing the store module (on-device crash guard)", async () => {
    store.ownership.current = "expo";
    expect(await isBillingAvailable()).toBe(false);
    expect(await fetchPremiumProduct()).toBeNull();
    expect(store.initConnection).not.toHaveBeenCalled();
    expect(store.fetchProducts).not.toHaveBeenCalled();
  });

  it("false on web without touching the store", async () => {
    store.platformOS.current = "web";
    expect(await isBillingAvailable()).toBe(false);
    expect(store.initConnection).not.toHaveBeenCalled();
    expect(await fetchPremiumProduct()).toBeNull();
  });

  it("true when the store connects; product fetch fails soft to null", async () => {
    expect(await isBillingAvailable()).toBe(true);
    store.fetchProducts.mockRejectedValueOnce(new Error("store down"));
    expect(await fetchPremiumProduct()).toBeNull();
  });

  it("maps the fetched product and nulls on empty/failing fetch", async () => {
    expect(await fetchPremiumProduct()).toEqual({
      id: "stridebot_premium_monthly",
      title: "Premium",
      displayPrice: "$4.99",
    });
    store.fetchProducts.mockResolvedValueOnce([]);
    expect(await fetchPremiumProduct()).toBeNull();
  });
});

describe("purchasePremium (iOS)", () => {
  it("verifies the receipt server-side before finishing the transaction", async () => {
    const pending = purchasePremium();
    // Let the flow register listeners + dispatch the purchase.
    await vi.waitFor(() => expect(store.updatedCbs).toHaveLength(1));
    expect(store.requestPurchase).toHaveBeenCalledWith(
      expect.objectContaining({ type: "subs" }),
    );
    store.updatedCbs[0]({ productId: PREMIUM_PRODUCT_ID });
    const result = await pending;
    expect(result.plan).toBe("monthly");
    expect(store.getReceiptDataIOS).toHaveBeenCalled();
    expect(apiCalls).toEqual([
      { path: "/api/miniapp/billing/apple/verify", body: JSON.stringify({ receipt: "receipt-b64" }) },
    ]);
    expect(store.finishTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ isConsumable: false }),
    );
    for (const sub of store.subs) expect(sub.remove).toHaveBeenCalled();
  });

  it("rejects when the backend verification fails and does not finish", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("invalid receipt"));
    const pending = purchasePremium();
    const assertion = expect(pending).rejects.toThrow("invalid receipt");
    await vi.waitFor(() => expect(store.updatedCbs).toHaveLength(1));
    store.updatedCbs[0]({ productId: PREMIUM_PRODUCT_ID });
    await assertion;
    expect(store.finishTransaction).not.toHaveBeenCalled();
  });

  it("still resolves when finishTransaction fails after a verified grant", async () => {
    store.finishTransaction.mockRejectedValueOnce(new Error("already finished"));
    const pending = purchasePremium();
    await vi.waitFor(() => expect(store.updatedCbs).toHaveLength(1));
    store.updatedCbs[0]({ productId: PREMIUM_PRODUCT_ID });
    const result = await pending;
    expect(result.plan).toBe("monthly");
  });

  it("rejects unexpected products and surfaces store errors", async () => {
    const pending = purchasePremium();
    const assertion = expect(pending).rejects.toThrow("Unexpected product");
    await vi.waitFor(() => expect(store.updatedCbs).toHaveLength(1));
    store.updatedCbs[0]({ productId: "someone_elses_sku" });
    await assertion;

    const pending2 = purchasePremium();
    const assertion2 = expect(pending2).rejects.toThrow("user cancelled");
    // Wait for the SECOND purchase's listener (the first purchase's
    // callback is still in the array — invoking it would no-op).
    await vi.waitFor(() => expect(store.errorCbs).toHaveLength(2));
    store.errorCbs[1]({ message: "user cancelled" });
    await assertion2;
  });
});

describe("purchasePremium (Android)", () => {
  beforeEach(() => {
    store.platformOS.current = "android";
  });

  it("passes the Play offer token and verifies the purchase token", async () => {
    store.fetchProducts.mockResolvedValue([
      {
        id: "stridebot_premium_monthly",
        title: "Premium",
        displayPrice: "$4.99",
        subscriptionOffers: [{ offerToken: "offer-123" }],
      },
    ]);
    const pending = purchasePremium();
    await vi.waitFor(() => expect(store.updatedCbs).toHaveLength(1));
    const reqArg = store.requestPurchase.mock.calls[0]?.[0] as unknown as {
      request: { google: { subscriptionOffers?: { offerToken?: string }[] } };
    };
    expect(reqArg.request.google.subscriptionOffers).toEqual([
      { sku: "stridebot_premium_monthly", offerToken: "offer-123" },
    ]);
    store.updatedCbs[0]({ productId: PREMIUM_PRODUCT_ID, purchaseToken: "play-token" });
    await pending;
    expect(apiCalls).toEqual([
      { path: "/api/miniapp/billing/google/verify", body: JSON.stringify({ purchase_token: "play-token" }) },
    ]);
  });

  it("refuses to start without a Play offer token", async () => {
    store.fetchProducts.mockResolvedValue([
      { id: "stridebot_premium_monthly", title: "Premium", displayPrice: "$4.99", subscriptionOffers: [] },
    ]);
    await expect(purchasePremium()).rejects.toThrow("No subscription offer");
    expect(store.requestPurchase).not.toHaveBeenCalled();
  });
});

describe("restorePurchases", () => {
  it("re-verifies matching purchases and ignores other products", async () => {
    store.getAvailablePurchases.mockResolvedValue([
      { productId: "other_sku" },
      { productId: PREMIUM_PRODUCT_ID },
    ]);
    const result = await restorePurchases();
    expect(result?.plan).toBe("monthly");
    expect(apiCalls).toHaveLength(1);
    expect(apiCalls[0].path).toBe("/api/miniapp/billing/apple/verify");
  });

  it("returns null when nothing restorable verifies", async () => {
    store.getAvailablePurchases.mockResolvedValue([]);
    expect(await restorePurchases()).toBeNull();
    store.getAvailablePurchases.mockResolvedValue([{ productId: PREMIUM_PRODUCT_ID }]);
    vi.mocked(api).mockRejectedValueOnce(new Error("subscription expired"));
    expect(await restorePurchases()).toBeNull();
  });
});
