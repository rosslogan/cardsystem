-- DropIndex
DROP INDEX "Attachment_cardId_idx";

-- AlterTable
ALTER TABLE "Attachment" ADD COLUMN     "checksumSha256" TEXT;

-- CreateIndex
CREATE INDEX "Attachment_cardId_createdAt_idx" ON "Attachment"("cardId", "createdAt");
