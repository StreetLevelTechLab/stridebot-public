// Native sparkline (port of the web Sparkline): trend-colored polyline
// with a soft area fill and an optional dashed target line (portfolio
// goal). viewBox stretched to the container so it fills card rows
// edge-to-edge; vector-effect keeps the stroke constant.

import React from "react";
import Svg, { Defs, LinearGradient, Stop, Polyline, Line } from "react-native-svg";
import { sparklinePoints, sparklineTargetY } from "./format";
import { useShell } from "./store";

export function Sparkline({
  data,
  height = 36,
  stroke,
  target,
}: {
  data: number[];
  height?: number;
  stroke?: string;
  target?: number;
}) {
  const { palette } = useShell();
  const gid = `sf-${React.useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const geom = React.useMemo(() => sparklinePoints(data), [data]);
  const W = 120;
  const H = 40;
  const pad = 2;
  // All hooks above the early return: data can flip valid/invalid
  // between renders on a mounted row, and a conditional hook here
  // would change hook order (rules-of-hooks crash).
  const finite = React.useMemo(() => data.filter((v) => Number.isFinite(v)), [data]);
  const points = React.useMemo(
    () => (geom ? geom.points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ") : ""),
    [geom],
  );
  if (!geom) return null;
  const { min, max } = geom;
  const up = finite[finite.length - 1] >= finite[0];
  const color = stroke || (up ? palette.gain : palette.loss);
  const targetY = sparklineTargetY(min, max, target);
  return (
    <Svg
      width="100%"
      height={height}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Defs>
        <LinearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={color} stopOpacity={0.28} />
          <Stop offset="1" stopColor={color} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Polyline
        points={`${pad},${H - pad} ${points} ${W - pad},${H - pad}`}
        fill={`url(#${gid})`}
        stroke="none"
      />
      <Polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {targetY != null ? (
        <Line
          x1={pad}
          x2={W - pad}
          y1={targetY}
          y2={targetY}
          stroke={palette.hint}
          strokeWidth={1}
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
    </Svg>
  );
}
