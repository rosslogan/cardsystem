import { useSyncExternalStore } from "react";

/**
 * Persisted "colourblind pattern mode" preference.
 *
 * The toggle overlays distinct geometric patterns (and text labels) on label
 * swatches so label meaning never relies on hue alone. State is stored in
 * localStorage and shared across components with a tiny external store, so any
 * number of swatches re-render together without prop drilling.
 */
const STORAGE_KEY = "cardsystem.colorblindPatternMode";
const listeners = new Set<() => void>();

export function getColorblindMode(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setColorblindMode(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Storage may be unavailable (private mode); the in-memory toggle still works.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React hook: subscribe to the persisted colourblind pattern-mode setting. */
export function useColorblindMode(): boolean {
  return useSyncExternalStore(subscribe, getColorblindMode, () => false);
}
