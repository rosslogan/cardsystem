-- Per-user UI preferences and board theming (Track 1).

-- Per-user preferences: server-side source of truth when signed in.
CREATE TABLE "UserPreference" (
    "userId" TEXT NOT NULL,
    "colorblindPatternMode" BOOLEAN NOT NULL DEFAULT false,
    "densityMode" TEXT NOT NULL DEFAULT 'compact',
    "uiOverridesJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserPreference_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "UserPreference"
    ADD CONSTRAINT "UserPreference_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Board theming: a curated preset id plus an optional custom accent colour.
ALTER TABLE "Board" ADD COLUMN "theme" TEXT NOT NULL DEFAULT 'deep-ocean';
ALTER TABLE "Board" ADD COLUMN "customAccentHex" TEXT;
