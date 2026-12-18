-- Bounded trigger -> action automation rules (Track 4).
-- Configs are structural JSON (list/label/user ids + an optional fixed comment
-- template); no card content is stored here.

CREATE TABLE "AutomationRule" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "triggerType" TEXT NOT NULL,
    "triggerConfigJson" JSONB NOT NULL,
    "actionType" TEXT NOT NULL,
    "actionConfigJson" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AutomationRule_boardId_enabled_idx" ON "AutomationRule"("boardId", "enabled");

ALTER TABLE "AutomationRule"
    ADD CONSTRAINT "AutomationRule_boardId_fkey"
    FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationRule"
    ADD CONSTRAINT "AutomationRule_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
