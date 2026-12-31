-- CreateEnum
CREATE TYPE "CodeDirection" AS ENUM ('DISCORD_TO_ROBLOX', 'ROBLOX_TO_DISCORD');

-- CreateTable
CREATE TABLE "account_links" (
    "id" TEXT NOT NULL,
    "discordUserId" TEXT NOT NULL,
    "discordUsername" TEXT,
    "robloxUserId" TEXT NOT NULL,
    "robloxUsername" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_codes" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "direction" "CodeDirection" NOT NULL,
    "discordUserId" TEXT,
    "discordUsername" TEXT,
    "robloxUserId" TEXT,
    "robloxUsername" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "account_links_discordUserId_key" ON "account_links"("discordUserId");

-- CreateIndex
CREATE UNIQUE INDEX "account_links_robloxUserId_key" ON "account_links"("robloxUserId");

-- CreateIndex
CREATE UNIQUE INDEX "verification_codes_codeHash_key" ON "verification_codes"("codeHash");

-- CreateIndex
CREATE INDEX "verification_codes_discordUserId_idx" ON "verification_codes"("discordUserId");

-- CreateIndex
CREATE INDEX "verification_codes_robloxUserId_idx" ON "verification_codes"("robloxUserId");

-- CreateIndex
CREATE INDEX "verification_codes_expiresAt_idx" ON "verification_codes"("expiresAt");
