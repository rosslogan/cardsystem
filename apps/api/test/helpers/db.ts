import { prisma } from "../../src/db";

/** Remove all rows between tests. CASCADE clears dependent tables. */
export async function resetDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "AuditLog", "Session", "User", "Workspace", "Board", "List", "Card" RESTART IDENTITY CASCADE',
  );
}
