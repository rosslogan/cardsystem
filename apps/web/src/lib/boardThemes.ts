import type { BoardThemeId } from "@cardsystem/shared";

/**
 * Curated board theme presets.
 *
 * Each preset bundles a saturated board backdrop gradient, a light-neutral list
 * surface with a distinct ring, a crisp card surface with a clear ring, and
 * scrollbar "harmony" tokens so the board and its scrollbars read as one unit.
 *
 * Class strings are kept literal so Tailwind emits them. All presets keep cards
 * light-surfaced, which guarantees text, badges and the `cb-pat-*` pattern
 * overlays stay legible regardless of the board accent.
 */
export interface BoardTheme {
  id: BoardThemeId;
  label: string;
  /** Board backdrop gradient stops (dark -> mid -> darkest). */
  backdrop: [string, string, string];
  /** List column surface + ring (Tailwind classes). */
  listSurface: string;
  listRing: string;
  /** Card surface + ring (Tailwind classes, including the hover ring). */
  cardSurface: string;
  cardRing: string;
  /** Accent hex used for small highlights/samples. */
  accent: string;
  /** Scrollbar harmony tokens (CSS colours). */
  scrollTrack: string;
  scrollThumb: string;
  scrollThumbHover: string;
}

const LIST_LIGHT = "bg-slate-100";
const LIST_LIGHT_RING = "ring-1 ring-slate-300 shadow-sm";
const CARD_LIGHT = "bg-white";
const CARD_LIGHT_RING = "ring-1 ring-slate-300 hover:ring-slate-500";

export const BOARD_THEMES: BoardTheme[] = [
  {
    id: "deep-ocean",
    label: "Deep Ocean",
    backdrop: ["#0b3a67", "#0e4f8a", "#082745"],
    listSurface: LIST_LIGHT,
    listRing: LIST_LIGHT_RING,
    cardSurface: CARD_LIGHT,
    cardRing: CARD_LIGHT_RING,
    accent: "#0e4f8a",
    scrollTrack: "rgba(191, 219, 254, 0.18)",
    scrollThumb: "rgba(191, 219, 254, 0.6)",
    scrollThumbHover: "rgba(219, 234, 254, 0.92)",
  },
  {
    id: "slate-indigo",
    label: "Slate Indigo",
    backdrop: ["#312e81", "#4338ca", "#1e1b4b"],
    listSurface: LIST_LIGHT,
    listRing: LIST_LIGHT_RING,
    cardSurface: CARD_LIGHT,
    cardRing: CARD_LIGHT_RING,
    accent: "#4338ca",
    scrollTrack: "rgba(199, 210, 254, 0.18)",
    scrollThumb: "rgba(199, 210, 254, 0.6)",
    scrollThumbHover: "rgba(224, 231, 255, 0.92)",
  },
  {
    id: "forest",
    label: "Forest",
    backdrop: ["#14532d", "#166534", "#052e16"],
    listSurface: LIST_LIGHT,
    listRing: LIST_LIGHT_RING,
    cardSurface: CARD_LIGHT,
    cardRing: CARD_LIGHT_RING,
    accent: "#166534",
    scrollTrack: "rgba(187, 247, 208, 0.18)",
    scrollThumb: "rgba(187, 247, 208, 0.55)",
    scrollThumbHover: "rgba(220, 252, 231, 0.92)",
  },
  {
    id: "plum",
    label: "Plum",
    backdrop: ["#4a044e", "#7e22ce", "#2e1065"],
    listSurface: LIST_LIGHT,
    listRing: LIST_LIGHT_RING,
    cardSurface: CARD_LIGHT,
    cardRing: CARD_LIGHT_RING,
    accent: "#7e22ce",
    scrollTrack: "rgba(233, 213, 255, 0.18)",
    scrollThumb: "rgba(233, 213, 255, 0.55)",
    scrollThumbHover: "rgba(243, 232, 255, 0.92)",
  },
  {
    id: "warm-charcoal",
    label: "Warm Charcoal",
    backdrop: ["#3f3f46", "#52525b", "#27272a"],
    listSurface: LIST_LIGHT,
    listRing: LIST_LIGHT_RING,
    cardSurface: CARD_LIGHT,
    cardRing: CARD_LIGHT_RING,
    accent: "#52525b",
    scrollTrack: "rgba(228, 228, 231, 0.18)",
    scrollThumb: "rgba(228, 228, 231, 0.5)",
    scrollThumbHover: "rgba(244, 244, 245, 0.9)",
  },
  {
    id: "high-contrast-mono",
    label: "High-Contrast Mono",
    backdrop: ["#0a0a0a", "#171717", "#000000"],
    listSurface: "bg-white",
    listRing: "ring-2 ring-slate-900 shadow-sm",
    cardSurface: "bg-white",
    cardRing: "ring-1 ring-slate-900 hover:ring-slate-700",
    accent: "#171717",
    scrollTrack: "rgba(255, 255, 255, 0.2)",
    scrollThumb: "rgba(255, 255, 255, 0.7)",
    scrollThumbHover: "rgba(255, 255, 255, 0.95)",
  },
  {
    id: "teal-dusk",
    label: "Teal Dusk",
    backdrop: ["#115e59", "#0f766e", "#134e4a"],
    listSurface: LIST_LIGHT,
    listRing: LIST_LIGHT_RING,
    cardSurface: CARD_LIGHT,
    cardRing: CARD_LIGHT_RING,
    accent: "#0f766e",
    scrollTrack: "rgba(153, 246, 228, 0.18)",
    scrollThumb: "rgba(153, 246, 228, 0.55)",
    scrollThumbHover: "rgba(204, 251, 241, 0.92)",
  },
  {
    id: "amber-slate",
    label: "Amber Slate",
    backdrop: ["#78350f", "#b45309", "#451a03"],
    listSurface: LIST_LIGHT,
    listRing: LIST_LIGHT_RING,
    cardSurface: CARD_LIGHT,
    cardRing: CARD_LIGHT_RING,
    accent: "#b45309",
    scrollTrack: "rgba(253, 230, 138, 0.2)",
    scrollThumb: "rgba(253, 230, 138, 0.6)",
    scrollThumbHover: "rgba(254, 243, 199, 0.92)",
  },
];

export const DEFAULT_BOARD_THEME: BoardThemeId = "deep-ocean";

export function isBoardThemeId(value: string): value is BoardThemeId {
  return BOARD_THEMES.some((theme) => theme.id === value);
}

export function getBoardTheme(id: string): BoardTheme {
  return BOARD_THEMES.find((theme) => theme.id === id) ?? BOARD_THEMES[0];
}

// --- Colour maths ----------------------------------------------------------

function parseHex(hex: string): [number, number, number] | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return null;
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  const part = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

function mix(hex: string, other: string, t: number): string {
  const a = parseHex(hex) ?? [0, 0, 0];
  const b = parseHex(other) ?? [0, 0, 0];
  return toHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
}

/** `amount < 0` darkens toward black; `amount > 0` lightens toward white. */
function shade(hex: string, amount: number): string {
  return amount < 0 ? mix(hex, "#000000", -amount) : mix(hex, "#ffffff", amount);
}

function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex) ?? [0, 0, 0];
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function isValidHexColor(value: string): boolean {
  return parseHex(value) !== null;
}

function linearChannel(value: number): number {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex) ?? [0, 0, 0];
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

/** WCAG contrast ratio between two hex colours (1..21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * WCAG luminance guard for custom accents.
 *
 * Board chrome (title, toolbar text) sits on the accent-tinted backdrop in
 * white, so the accent is darkened until it clears the given contrast ratio
 * against white. Badges/text/`cb-pat-*` overlays live on the light card
 * surfaces, which every preset (and every custom accent) keeps light.
 */
export function ensureReadableAccent(hex: string, against = "#ffffff", min = 4.5): string {
  let candidate = parseHex(hex) ? hex : "#334155";
  for (let i = 0; i < 30 && contrastRatio(candidate, against) < min; i += 1) {
    candidate = shade(candidate, -0.06);
    if (relativeLuminance(candidate) <= 0.0009) break;
  }
  return candidate;
}

/** Resolve a preset, applying (and guarding) an optional custom accent. */
export function resolveBoardTheme(id: string, customAccentHex?: string | null): BoardTheme {
  const base = getBoardTheme(id);
  if (!customAccentHex || !isValidHexColor(customAccentHex)) return base;
  const safe = ensureReadableAccent(customAccentHex, "#ffffff", 4.5);
  return {
    ...base,
    backdrop: [shade(safe, -0.25), safe, shade(safe, -0.55)],
    accent: safe,
    scrollTrack: hexToRgba(mix(safe, "#ffffff", 0.85), 0.18),
    scrollThumb: hexToRgba(mix(safe, "#ffffff", 0.6), 0.6),
    scrollThumbHover: hexToRgba(mix(safe, "#ffffff", 0.82), 0.92),
  };
}
