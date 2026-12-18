-- Postgres-backed SSO flow state (Track 5).
-- Pending OIDC authorization flows survive API restarts and work across
-- replicas. Rows are single-use (deleted on consume); expired rows are pruned.

CREATE TABLE "SsoFlowState" (
    "state" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "codeVerifier" TEXT NOT NULL,
    "redirectTo" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SsoFlowState_pkey" PRIMARY KEY ("state")
);

CREATE INDEX "SsoFlowState_expiresAt_idx" ON "SsoFlowState"("expiresAt");
