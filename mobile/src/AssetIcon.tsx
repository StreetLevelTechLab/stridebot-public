// Asset logo with the web chain (see assetIcon.ts): provider icon URL
// → pinned crypto CDN → logoapi tickers → deterministic colored badge.
// A failed image advances to the next candidate; exhausting the list
// renders the badge, so a row never shows a blank icon slot.

import { Image } from "expo-image";
import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import { SvgUri } from "react-native-svg";
import { assetIconSources, badgeColor, badgeLetters } from "./assetIcon";

/**
 * Per-URL load status across mounts: a dead candidate (404s are
 * common in the logoapi tier) is skipped immediately on remount
 * instead of refetching a known-dead URL every time the row
 * reappears (movers paging, list recycling).
 */
const iconStatus = new Map<string, "ok" | "dead">();

function firstAliveIndex(sources: string[]): number {
  const i = sources.findIndex((s) => iconStatus.get(s) !== "dead");
  return i === -1 ? sources.length : i;
}

export const AssetIcon = memo(function AssetIcon({
  symbol,
  assetType,
  icon,
  size = 22,
}: {
  symbol: string;
  assetType?: string | null;
  icon?: string | null;
  size?: number;
}) {
  const sources = useMemo(() => assetIconSources(symbol, assetType, icon), [symbol, assetType, icon]);
  const sourcesKey = sources.join("|");
  const [step, setStep] = useState(() => firstAliveIndex(sources));
  // A changed source list (e.g. the provider logo arriving later) resets
  // the chain; key on content, not identity (web parity).
  useEffect(() => setStep(firstAliveIndex(sources)), [sourcesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const advance = useCallback((failed: string | undefined) => {
    if (failed) iconStatus.set(failed, "dead");
    setStep((s) => s + 1);
  }, []);

  const src = sources[step];
  if (!src) {
    return (
      <View
        accessibilityElementsHidden
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: badgeColor(symbol),
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text
          style={{
            color: "#ffffff",
            fontFamily: "Inter",
            fontSize: Math.max(9, Math.round(size * 0.38)),
            fontWeight: "800",
          }}
        >
          {badgeLetters(symbol, assetType)}
        </Text>
      </View>
    );
  }
  // Native raster decoding cannot handle SVG — SvgUri renders it
  // (with onError advancing the chain); web handles both. Raster
  // sources go through expo-image (memory+disk cache): a coin icon
  // fetched once stays decoded across list recycling instead of
  // refetching on every remount (the ok/dead map below still skips
  // known-dead candidates instantly).
  const isSvg = src.split("?")[0].toLowerCase().endsWith(".svg");
  if (isSvg && Platform.OS !== "web") {
    return (
      <SvgUri
        key={src}
        uri={src}
        width={size}
        height={size}
        accessibilityElementsHidden
        onError={() => advance(src)}
      />
    );
  }
  return (
    <Image
      key={src}
      source={{ uri: src }}
      style={{ width: size, height: size, borderRadius: size / 2 }}
      accessibilityElementsHidden
      onLoad={() => iconStatus.set(src, "ok")}
      onError={() => advance(src)}
    />
  );
});
