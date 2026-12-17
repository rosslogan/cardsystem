import { createApp } from "../../src/app";
import { loadConfig, type AppConfig } from "../../src/config";
import type { Express } from "express";

/** Build a validated config from the ambient test env plus overrides. */
export function makeConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({ ...(process.env as Record<string, string>), ...overrides });
}

export function makeApp(overrides: Record<string, string> = {}): Express {
  return createApp(makeConfig(overrides));
}
