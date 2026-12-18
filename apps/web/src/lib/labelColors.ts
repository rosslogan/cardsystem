import type { LabelColor } from "@cardsystem/shared";

/**
 * Label swatch palette.
 *
 * The shared `LabelColor` enum is stable (the API and its tests key off these
 * values), so the upgrade lives here in the web layer. Hues are high-saturation
 * and spread across luminance (dark → light) so swatches stay distinguishable
 * by lightness as well as hue, and the ambiguous red/green pair is never the
 * only cue. Static class strings are kept literal so Tailwind emits them.
 */
export const LABEL_COLORS: Record<LabelColor, string> = {
  red: "bg-red-600",
  orange: "bg-orange-500",
  yellow: "bg-yellow-400",
  lime: "bg-lime-500",
  green: "bg-green-700",
  sky: "bg-sky-400",
  blue: "bg-blue-700",
  purple: "bg-purple-600",
  pink: "bg-pink-500",
  black: "bg-slate-900",
  grey: "bg-slate-500",
};

/**
 * A distinct geometric pattern per colour for the optional "colourblind pattern
 * mode". Patterns are dual-tone (light + dark strokes) so they stay visible on
 * both light (yellow, sky) and dark (blue, green, slate) swatches. Defined as
 * plain CSS in `src/index.css`.
 */
export const LABEL_PATTERN_CLASS: Record<LabelColor, string> = {
  red: "cb-pat-diag",
  orange: "cb-pat-dots",
  yellow: "cb-pat-checker",
  lime: "cb-pat-hlines",
  green: "cb-pat-stripes",
  sky: "cb-pat-grid",
  blue: "cb-pat-crosshatch",
  purple: "cb-pat-weave",
  pink: "cb-pat-rings",
  black: "cb-pat-plaid",
  grey: "cb-pat-bands",
};

export const LABEL_COLOR_OPTIONS: LabelColor[] = [
  "green",
  "yellow",
  "orange",
  "red",
  "purple",
  "blue",
  "sky",
  "lime",
  "pink",
  "black",
  "grey",
];

export function labelColorClass(color: string): string {
  return LABEL_COLORS[color as LabelColor] ?? "bg-slate-400";
}

/** Pattern class for a colour; empty string when pattern mode is off. */
export function labelPatternClass(color: string): string {
  return LABEL_PATTERN_CLASS[color as LabelColor] ?? "";
}

/**
 * Combined swatch classes. In pattern mode the colour is backed by its
 * geometric pattern; swatches are squared off so the pattern reads clearly.
 */
export function labelSwatchClass(color: string, patternMode: boolean): string {
  const base = labelColorClass(color);
  if (!patternMode) return `${base} rounded-full`;
  return `${base} ${labelPatternClass(color)} rounded-sm`;
}
