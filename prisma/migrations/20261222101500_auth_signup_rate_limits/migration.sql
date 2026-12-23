CREATE TABLE "AuthSignupRateLimit" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "windowStartedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthSignupRateLimit_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "AuthSignupRateLimit_expiresAt_idx"
ON "AuthSignupRateLimit"("expiresAt");
