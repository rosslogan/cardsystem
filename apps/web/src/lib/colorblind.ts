import { useSyncExternalStore } from "react";
import type { DensityMode } from "@cardsystem/shared";

/**
 * Persisted UI preferences: colourblind pattern mode + density mode.
 *
 * When the user is signed in, Postgres (via `GET`/`PATCH /api/me/preferences`)
 * is the source of truth: `App` hydrates this store once auth loads and
 * registers a sync callback so toggles are persisted server-side. localStorage
 * stays a fast local cache and the fallback for signed-out / offline use.
 */
const PATTERN_KEY = "cardsystem.colorblindPatternMode";
const DENSITY_KEY = "cardsystem.densityMode";

export interface UiPreferenceSnapshot {
  colorblindPatternMode: boolean;
  densityMode: DensityMode;
}

type PreferenceSync = (patch: Partial<UiPreferenceSnapshot>) => void;

const listeners = new Set<() => void>();
let serverSync: PreferenceSync | null = null;

function readLocal(): UiPreferenceSnapshot {
  let colorblindPatternMode = false;
  let densityMode: DensityMode = "compact";
  try {
    colorblindPatternMode = window.localStorage.getItem(PATTERN_KEY) === "true";
    const stored = window.localStorage.getItem(DENSITY_KEY);
    if (stored === "comfortable" || stored === "compact") densityMode = stored;
  } catch {
    // Storage may be unavailable (private mode); fall back to defaults.
  }
  return { colorblindPatternMode, densityMode };
}

let snapshot: UiPreferenceSnapshot = readLocal();

function persist(next: UiPreferenceSnapshot): void {
  try {
    window.localStorage.setItem(PATTERN_KEY, next.colorblindPatternMode ? "true" : "false");
    window.localStorage.setItem(DENSITY_KEY, next.densityMode);
  } catch {
    // Ignore cache write failures; the toggle still works in-memory.
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function apply(patch: Partial<UiPreferenceSnapshot>, syncToServer: boolean): void {
  snapshot = { ...snapshot, ...patch };
  persist(snapshot);
  emit();
  if (syncToServer && serverSync) serverSync(patch);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getUiPreferences(): UiPreferenceSnapshot {
  return snapshot;
}

export function getColorblindMode(): boolean {
  return snapshot.colorblindPatternMode;
}

export function setColorblindMode(enabled: boolean): void {
  apply({ colorblindPatternMode: enabled }, true);
}

export function setDensityMode(mode: DensityMode): void {
  apply({ densityMode: mode }, true);
}

/** Hydrate from the server without echoing a PATCH back to it. */
export function hydrateUiPreferences(patch: Partial<UiPreferenceSnapshot>): void {
  apply(patch, false);
}

/** Register the signed-in persistence callback (null when signed out). */
export function setPreferenceSync(sync: PreferenceSync | null): void {
  serverSync = sync;
}

export function useUiPreferences(): UiPreferenceSnapshot {
  return useSyncExternalStore(subscribe, getUiPreferences, () => snapshot);
}

/** Subscribe to just the colourblind pattern-mode setting. */
export function useColorblindMode(): boolean {
  return useUiPreferences().colorblindPatternMode;
}

/** Subscribe to just the density mode. */
export function useDensityMode(): DensityMode {
  return useUiPreferences().densityMode;
}
