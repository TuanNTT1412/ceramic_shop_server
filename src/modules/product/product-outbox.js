async function allocateProductVersion(tx, productId) {
  const [{ version }] = await tx.$queryRaw`
    SELECT public.allocate_outbox_version('PRODUCT'::"OutboxAggregateType", ${productId}) AS version
  `;
  return version;
}

async function recordProductChange(tx, productId, aggregateVersion) {
  await tx.outboxEvent.create({
    data: {
      aggregateType: 'PRODUCT',
      aggregateId: productId,
      aggregateVersion,
      eventType: 'PRODUCT_CHANGED',
      payload: { schemaVersion: 1, productId },
    },
  });
}

// The existing Outbox enum supports PRODUCT and STORE_POLICY. Shared catalog
// aggregates use a reserved non-product key and an explicitly typed payload.
async function recordCatalogChange(tx, entity, entityId) {
  const aggregateId = `catalog:${entity}:${entityId}`;
  const aggregateVersion = await allocateProductVersion(tx, aggregateId);
  await tx.outboxEvent.create({
    data: {
      aggregateType: 'PRODUCT',
      aggregateId,
      aggregateVersion,
      eventType: 'PRODUCT_CHANGED',
      payload: { schemaVersion: 1, entity, entityId },
    },
  });
}

module.exports = { allocateProductVersion, recordProductChange, recordCatalogChange };
