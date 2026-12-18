import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prisma } from "../src/db";
import { makeApp } from "./helpers/app";
import { resetDatabase } from "./helpers/db";
import { createActor } from "./helpers/seed";

/**
 * Per-user preferences (`GET`/`PATCH /api/me/preferences`).
 *
 * Postgres is the source of truth for signed-in users; the web client mirrors
 * these into localStorage.
 */

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /api/me/preferences", () => {
  it("requires authentication", async () => {
    await request(makeApp()).get("/api/me/preferences").expect(401);
  });

  it("returns documented defaults and persists the row", async () => {
    const actor = await createActor("pref-defaults@example.test");

    const res = await request(makeApp())
      .get("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .expect(200);

    expect(res.body.preferences).toEqual({
      colorblindPatternMode: false,
      densityMode: "compact",
      uiOverrides: null,
    });

    const row = await prisma.userPreference.findUnique({ where: { userId: actor.user.id } });
    expect(row).not.toBeNull();
  });
});

describe("PATCH /api/me/preferences", () => {
  it("requires authentication", async () => {
    await request(makeApp())
      .patch("/api/me/preferences")
      .send({ densityMode: "compact" })
      .expect(401);
  });

  it("applies a partial update and returns the updated DTO", async () => {
    const actor = await createActor("pref-update@example.test");
    const app = makeApp();

    const first = await request(app)
      .patch("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .send({ colorblindPatternMode: true })
      .expect(200);
    expect(first.body.preferences).toEqual({
      colorblindPatternMode: true,
      densityMode: "compact",
      uiOverrides: null,
    });

    const second = await request(app)
      .patch("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .send({ densityMode: "comfortable", uiOverrides: { labelStyle: "chips" } })
      .expect(200);
    expect(second.body.preferences.colorblindPatternMode).toBe(true);
    expect(second.body.preferences.densityMode).toBe("comfortable");
    expect(second.body.preferences.uiOverrides).toEqual({ labelStyle: "chips" });

    const read = await request(app)
      .get("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .expect(200);
    expect(read.body.preferences).toEqual(second.body.preferences);
  });

  it("writes an audit row for the update", async () => {
    const actor = await createActor("pref-audit@example.test");
    await request(makeApp())
      .patch("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .send({ colorblindPatternMode: true })
      .expect(200);

    const audits = await prisma.auditLog.findMany({ where: { action: "PREFERENCE_UPDATE" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].entityId).toBe(actor.user.id);
    // No PHI/preference values are copied into the audit metadata.
    expect(audits[0].metadataJson ?? null).toBeNull();
  });

  it("rejects empty and invalid payloads with 400", async () => {
    const actor = await createActor("pref-400@example.test");
    const app = makeApp();

    await request(app).patch("/api/me/preferences").set("Cookie", actor.cookie).send({}).expect(400);
    await request(app)
      .patch("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .send({ densityMode: "sparse" })
      .expect(400);
    await request(app)
      .patch("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .send({ colorblindPatternMode: "yes" })
      .expect(400);
    // Unknown keys are rejected (strict) and overrides are bounded.
    await request(app)
      .patch("/api/me/preferences")
      .set("Cookie", actor.cookie)
      .send({ uiOverrides: { labelStyle: "chips" }, unexpected: true })
      .expect(400);
  });

  it("is scoped per user", async () => {
    const a = await createActor("pref-a@example.test");
    const b = await createActor("pref-b@example.test");
    const app = makeApp();

    await request(app)
      .patch("/api/me/preferences")
      .set("Cookie", a.cookie)
      .send({ densityMode: "comfortable" })
      .expect(200);

    const bRes = await request(app)
      .get("/api/me/preferences")
      .set("Cookie", b.cookie)
      .expect(200);
    expect(bRes.body.preferences.densityMode).toBe("compact");
  });
});
