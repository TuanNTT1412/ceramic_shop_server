BEGIN;

CREATE TABLE "StorePolicy" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT,
    "draftContent" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StorePolicy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "store_policy_active_content_check"
        CHECK (NOT "isActive" OR ("content" IS NOT NULL AND "content" ~ '[^[:space:]]'))
);

CREATE UNIQUE INDEX "StorePolicy_code_key" ON "StorePolicy" ("code");

COMMIT;
