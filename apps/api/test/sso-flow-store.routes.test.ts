import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/db";
import { resetDatabase } from "./helpers/db";
import { PrismaSsoFlowStore } from "../src/oidc";

/**
 * Postgres-backed SSO flow store: create, single-use consume, expiry rejection,
 * replay rejection, and durability across a simulated process restart.
 */

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("PrismaSsoFlowStore", () => {
  it("consumes a flow exactly once (single-use / replay-safe)", async () => {
    const store = new PrismaSsoFlowStore();
    const flow = await store.start(600);

    const consumed = await store.consume(flow.state);
    expect(consumed?.nonce).toBe(flow.nonce);
    expect(consumed?.verifier).toBeTruthy();

    // Replay of the same state yields nothing.
    expect(await store.consume(flow.state)).toBeNull();
  });

  it("rejects an expired flow", async () => {
    const store = new PrismaSsoFlowStore();
    const expired = await store.start(-1);
    expect(await store.consume(expired.state)).toBeNull();
  });

  it("survives a process restart (state persists in Postgres)", async () => {
    const before = new PrismaSsoFlowStore();
    const flow = await before.start(600);

    // A brand-new instance stands in for a restarted / other replica.
    const afterRestart = new PrismaSsoFlowStore();
    const consumed = await afterRestart.consume(flow.state);
    expect(consumed?.nonce).toBe(flow.nonce);
  });

  it("prunes expired rows on start", async () => {
    const store = new PrismaSsoFlowStore();
    await prisma.ssoFlowState.create({
      data: { state: "stale", nonce: "n", codeVerifier: "v", expiresAt: new Date(Date.now() - 1000) },
    });
    await store.start(600);
    expect(await prisma.ssoFlowState.findUnique({ where: { state: "stale" } })).toBeNull();
  });
});
