BEGIN;

CREATE TYPE "AttributeScope" AS ENUM ('PRODUCT', 'VARIANT');
CREATE TYPE "AttributeCardinality" AS ENUM ('SINGLE', 'MULTIPLE');
CREATE TYPE "OutboxAggregateType" AS ENUM ('PRODUCT', 'STORE_POLICY');
CREATE TYPE "OutboxEventType" AS ENUM ('PRODUCT_CHANGED', 'PRODUCT_REMOVED', 'STORE_POLICY_PUBLISHED', 'STORE_POLICY_WITHDRAWN');
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'DEAD');

CREATE TABLE "AttributeType" (
    "id" TEXT PRIMARY KEY,
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "scope" "AttributeScope" NOT NULL,
    "cardinality" "AttributeCardinality" NOT NULL,
    "isRequired" BOOLEAN NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX "AttributeType_code_key" ON "AttributeType" ("code");
CREATE UNIQUE INDEX "AttributeType_id_scope_cardinality_key"
    ON "AttributeType" ("id", "scope", "cardinality");

CREATE TABLE "AttributeValue" (
    "id" TEXT PRIMARY KEY,
    "attributeTypeId" TEXT NOT NULL,
    "scope" "AttributeScope" NOT NULL,
    "cardinality" "AttributeCardinality" NOT NULL,
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "aliases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "domainEntityId" TEXT,
    "domainKgVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "attribute_value_type_fkey"
        FOREIGN KEY ("attributeTypeId", "scope", "cardinality")
        REFERENCES "AttributeType" ("id", "scope", "cardinality") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "attribute_value_mapping_check"
        CHECK (("domainEntityId" IS NULL AND "domainKgVersion" IS NULL)
            OR (NULLIF(btrim("domainEntityId"), '') IS NOT NULL
                AND NULLIF(btrim("domainKgVersion"), '') IS NOT NULL))
);
CREATE UNIQUE INDEX "AttributeValue_attributeTypeId_code_key" ON "AttributeValue" ("attributeTypeId", "code");
CREATE UNIQUE INDEX "attribute_value_identity_key"
    ON "AttributeValue" ("id", "attributeTypeId", "scope", "cardinality");
CREATE INDEX "AttributeValue_attributeTypeId_isActive_idx" ON "AttributeValue" ("attributeTypeId", "isActive");

CREATE TABLE "ProductAttributeAssignment" (
    "productId" TEXT NOT NULL,
    "attributeValueId" TEXT NOT NULL,
    "attributeTypeId" TEXT NOT NULL,
    "scope" "AttributeScope" NOT NULL DEFAULT 'PRODUCT',
    "cardinality" "AttributeCardinality" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductAttributeAssignment_pkey" PRIMARY KEY ("productId", "attributeValueId"),
    CONSTRAINT "ProductAttributeAssignment_productId_fkey"
        FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "product_assignment_value_fkey"
        FOREIGN KEY ("attributeValueId", "attributeTypeId", "scope", "cardinality")
        REFERENCES "AttributeValue" ("id", "attributeTypeId", "scope", "cardinality")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "product_assignment_scope_check" CHECK ("scope" = 'PRODUCT')
);
CREATE INDEX "ProductAttributeAssignment_productId_attributeTypeId_idx"
    ON "ProductAttributeAssignment" ("productId", "attributeTypeId");
CREATE INDEX "ProductAttributeAssignment_attributeValueId_idx" ON "ProductAttributeAssignment" ("attributeValueId");
CREATE UNIQUE INDEX "product_assignment_single_key" ON "ProductAttributeAssignment" ("productId", "attributeTypeId")
    WHERE "cardinality" = 'SINGLE';

CREATE TABLE "VariantAttributeAssignment" (
    "variantId" TEXT NOT NULL,
    "attributeValueId" TEXT NOT NULL,
    "attributeTypeId" TEXT NOT NULL,
    "scope" "AttributeScope" NOT NULL DEFAULT 'VARIANT',
    "cardinality" "AttributeCardinality" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VariantAttributeAssignment_pkey" PRIMARY KEY ("variantId", "attributeValueId"),
    CONSTRAINT "VariantAttributeAssignment_variantId_fkey"
        FOREIGN KEY ("variantId") REFERENCES "ProductVariant" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "variant_assignment_value_fkey"
        FOREIGN KEY ("attributeValueId", "attributeTypeId", "scope", "cardinality")
        REFERENCES "AttributeValue" ("id", "attributeTypeId", "scope", "cardinality")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "variant_assignment_scope_check" CHECK ("scope" = 'VARIANT')
);
CREATE INDEX "VariantAttributeAssignment_variantId_attributeTypeId_idx"
    ON "VariantAttributeAssignment" ("variantId", "attributeTypeId");
CREATE INDEX "VariantAttributeAssignment_attributeValueId_idx" ON "VariantAttributeAssignment" ("attributeValueId");
CREATE UNIQUE INDEX "variant_assignment_single_key" ON "VariantAttributeAssignment" ("variantId", "attributeTypeId")
    WHERE "cardinality" = 'SINGLE';

CREATE TABLE "OutboxEvent" (
    "id" TEXT PRIMARY KEY,
    "aggregateType" "OutboxAggregateType" NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "aggregateVersion" BIGINT NOT NULL,
    "eventType" "OutboxEventType" NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "lockToken" TEXT,
    "processedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "outbox_aggregate_event_check" CHECK (
        ("aggregateType" = 'PRODUCT' AND "eventType" IN ('PRODUCT_CHANGED', 'PRODUCT_REMOVED'))
        OR ("aggregateType" = 'STORE_POLICY' AND "eventType" IN ('STORE_POLICY_PUBLISHED', 'STORE_POLICY_WITHDRAWN'))
    ),
    CONSTRAINT "outbox_version_check" CHECK ("aggregateVersion" > 0),
    CONSTRAINT "outbox_attempts_check" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX "outbox_aggregate_version_key"
    ON "OutboxEvent" ("aggregateType", "aggregateId", "aggregateVersion");
CREATE INDEX "OutboxEvent_status_nextAttemptAt_idx" ON "OutboxEvent" ("status", "nextAttemptAt");
CREATE INDEX "OutboxEvent_status_leaseUntil_idx" ON "OutboxEvent" ("status", "leaseUntil");

-- Keep the high-water mark independent of row retention. Gaps are expected.
CREATE SEQUENCE "OutboxAggregateVersionSeq" AS BIGINT START WITH 1 CACHE 1 NO CYCLE;
CREATE FUNCTION allocate_outbox_version("OutboxAggregateType", TEXT) RETURNS BIGINT
LANGUAGE plpgsql STRICT VOLATILE SET search_path = pg_catalog, public
AS $$
BEGIN
    IF btrim($2) = '' THEN
        RAISE EXCEPTION 'Outbox aggregate ID cannot be empty' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ceramic_shop:outbox:' || $1::text || ':' || $2, 0));
    RETURN nextval('public."OutboxAggregateVersionSeq"'::regclass);
END;
$$;

COMMIT;
