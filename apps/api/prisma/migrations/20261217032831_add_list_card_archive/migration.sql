-- AlterTable
ALTER TABLE "Card" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "List" ADD COLUMN     "archivedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Card_listId_archivedAt_idx" ON "Card"("listId", "archivedAt");

-- CreateIndex
CREATE INDEX "List_boardId_archivedAt_idx" ON "List"("boardId", "archivedAt");
