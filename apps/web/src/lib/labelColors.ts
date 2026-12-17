import type { LabelColor } from "@cardsystem/shared";

/** Tailwind classes for the label swatches (kept static so Tailwind emits them). */
export const LABEL_COLORS: Record<LabelColor, string> = {
  green: "bg-green-500",
  yellow: "bg-yellow-400",
  orange: "bg-orange-500",
  red: "bg-red-500",
  purple: "bg-purple-500",
  blue: "bg-blue-500",
  sky: "bg-sky-400",
  lime: "bg-lime-500",
  pink: "bg-pink-500",
  black: "bg-slate-900",
  grey: "bg-slate-400",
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
