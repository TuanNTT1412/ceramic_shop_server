const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { test, after } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { seedAttributes } = require('../prisma/seed-attributes');
const { catalog } = require('../prisma/attribute-catalog');

const url = new URL(process.env.DATABASE_URL || 'postgresql://invalid/');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_test')) {
  throw new Error('Set DATABASE_URL to a dedicated local PostgreSQL database named *_test.');
}

const db = new PrismaClient();
after(() => db.$disconnect());

async function rejectsSql(tx, sqlState, query, ...values) {
  await tx.$executeRawUnsafe('SAVEPOINT invalid_attribute_test');
  try {
    await assert.rejects(tx.$executeRawUnsafe(query, ...values),
      error => error.code === 'P2010' && [].concat(sqlState).includes(error.meta?.code));
  } finally {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT invalid_attribute_test');
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT invalid_attribute_test');
  }
}

test('seed inserts the exact starter catalog and preserves edits and inactive values', async () => {
  const before = await seedAttributes(db);
  assert.equal(before.catalogTypes, 11);
  assert.deepEqual(await db.attributeType.findMany({
    orderBy: { code: 'asc' },
    select: { code: true, displayName: true, scope: true, cardinality: true, isRequired: true },
  }), catalog.map(({ values, ...type }) => type).sort((a, b) => a.code.localeCompare(b.code, 'en')));
  const type = await db.attributeType.findUniqueOrThrow({ where: { code: 'COLOR' } });
  const where = { attributeTypeId_code: { attributeTypeId: type.id, code: 'WHITE' } };
  const original = await db.attributeValue.findUniqueOrThrow({ where });
  const manual = await db.attributeValue.create({
    data: {
      attributeTypeId: type.id, scope: type.scope, cardinality: type.cardinality,
      code: `MANUAL_${randomUUID()}`, displayName: 'Manual value',
    },
  });
  try {
    const edited = await db.attributeValue.update({ where, data: { displayName: 'Edited', isActive: false } });
    const count = await db.attributeValue.count();
    for (let run = 0; run < 2; run++) {
      const result = await seedAttributes(db);
      assert.equal(result.createdTypes, 0);
      assert.equal(result.createdValues, 0);
    }
    assert.equal(await db.attributeValue.count(), count);
    assert.deepEqual(await db.attributeValue.findUniqueOrThrow({ where }), edited);
    assert.deepEqual(await db.attributeValue.findUniqueOrThrow({ where: { id: manual.id } }), manual);
  } finally {
    await db.attributeValue.update({ where, data: {
      displayName: original.displayName, isActive: original.isActive, updatedAt: original.updatedAt,
    } });
    await db.attributeValue.delete({ where: { id: manual.id } });
  }
});

test('PostgreSQL enforces assignment scope, groups, uniqueness and delete rules', async () => {
  const rollback = new Error('Rollback isolated fixtures');
  await assert.rejects(db.$transaction(async tx => {
    const category = await tx.category.create({ data: { name: randomUUID() } });
    const product = await tx.product.create({ data: { categoryId: category.id, name: 'Fixture' } });
    const variant = await tx.productVariant.create({
      data: { productId: product.id, variantName: 'Fixture', price: 100, stockQuantity: 1 },
    });
    async function type(scope, cardinality) {
      return tx.attributeType.create({ data: { scope, cardinality, code: randomUUID(), displayName: 'Fixture' } });
    }
    async function value(t) {
      return tx.attributeValue.create({
        data: { attributeTypeId: t.id, scope: t.scope, cardinality: t.cardinality, code: randomUUID(), displayName: 'Fixture' },
      });
    }
    const productType = await type('PRODUCT', 'SINGLE');
    const variantType = await type('VARIANT', 'SINGLE');
    const multiple = await type('VARIANT', 'MULTIPLE');
    const [p1, p2, v1, v2, m1, m2] = await Promise.all(
      [productType, productType, variantType, variantType, multiple, multiple].map(value),
    );
    const valueSql = 'INSERT INTO "AttributeValue" (id,"attributeTypeId",scope,cardinality,code,"displayName","updatedAt","domainEntityId") VALUES ($1,$2,$3::"AttributeScope",$4::"AttributeCardinality",$1,$1,now(),$5)';
    await rejectsSql(tx, '23503', valueSql, randomUUID(), productType.id, 'VARIANT', 'SINGLE', null);
    await rejectsSql(tx, '23503', valueSql, randomUUID(), productType.id, 'PRODUCT', 'MULTIPLE', null);
    await rejectsSql(tx, '23514', valueSql, randomUUID(), productType.id, 'PRODUCT', 'SINGLE', 'Style:modern');
    const productSql = 'INSERT INTO "ProductAttributeAssignment" ("productId","attributeValueId","attributeTypeId",scope,cardinality) VALUES ($1,$2,$3,$4::"AttributeScope",$5::"AttributeCardinality")';
    const variantSql = 'INSERT INTO "VariantAttributeAssignment" ("variantId","attributeValueId","attributeTypeId",scope,cardinality) VALUES ($1,$2,$3,$4::"AttributeScope",$5::"AttributeCardinality")';
    await rejectsSql(tx, '23514', productSql, product.id, v1.id, variantType.id, 'VARIANT', 'SINGLE');
    await rejectsSql(tx, '23514', variantSql, variant.id, p1.id, productType.id, 'PRODUCT', 'SINGLE');
    await rejectsSql(tx, '23503', variantSql, variant.id, v1.id, multiple.id, 'VARIANT', 'SINGLE');
    await tx.$executeRawUnsafe(productSql, product.id, p1.id, productType.id, 'PRODUCT', 'SINGLE');
    await tx.$executeRawUnsafe(variantSql, variant.id, v1.id, variantType.id, 'VARIANT', 'SINGLE');
    await rejectsSql(tx, '23505', productSql, product.id, p1.id, productType.id, 'PRODUCT', 'SINGLE');
    await rejectsSql(tx, '23505', productSql, product.id, p2.id, productType.id, 'PRODUCT', 'SINGLE');
    await rejectsSql(tx, '23505', variantSql, variant.id, v2.id, variantType.id, 'VARIANT', 'SINGLE');
    for (const v of [m1, m2]) {
      await tx.$executeRawUnsafe(variantSql, variant.id, v.id, multiple.id, 'VARIANT', 'MULTIPLE');
    }
    const restrictViolation = ['23001', '23503'];
    await rejectsSql(tx, restrictViolation, 'DELETE FROM "AttributeValue" WHERE id=$1', m1.id);
    await rejectsSql(tx, restrictViolation, 'DELETE FROM "AttributeType" WHERE id=$1', multiple.id);
    await tx.attributeValue.update({ where: { id: m1.id }, data: { isActive: false } });
    assert.equal(await tx.variantAttributeAssignment.count({ where: { variantId: variant.id } }), 3);
    await tx.product.delete({ where: { id: product.id } });
    assert.equal(await tx.productAttributeAssignment.count({ where: { productId: product.id } }), 0);
    assert.equal(await tx.variantAttributeAssignment.count({ where: { variantId: variant.id } }), 0);
    throw rollback;
  }), error => error === rollback);
});

test('outbox serializes the same aggregate and retains version order after pruning', async () => {
  const aggregateId = randomUUID();
  async function allocate(tx) {
    const [row] = await tx.$queryRaw`SELECT public.allocate_outbox_version('PRODUCT'::"OutboxAggregateType", ${aggregateId}) AS version`;
    return row.version;
  }
  const insert = (tx, aggregateVersion) => tx.outboxEvent.create({
    data: { aggregateType: 'PRODUCT', aggregateId, aggregateVersion, eventType: 'PRODUCT_CHANGED', payload: {} },
  });
  let signalFirstLocked;
  let releaseFirst;
  let signalSecondPid;
  const firstLocked = new Promise(resolve => { signalFirstLocked = resolve; });
  const firstCanCommit = new Promise(resolve => { releaseFirst = resolve; });
  const secondPid = new Promise(resolve => { signalSecondPid = resolve; });
  const first = db.$transaction(async tx => {
    const version = await allocate(tx);
    await insert(tx, version);
    signalFirstLocked();
    await firstCanCommit;
    return version;
  }, { timeout: 12000 });
  let second;
  try {
    await Promise.race([firstLocked, first]);
    second = db.$transaction(async tx => {
      const [{ pid }] = await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
      signalSecondPid(pid);
      const version = await allocate(tx);
      await insert(tx, version);
      return version;
    }, { timeout: 12000 });
    const pid = await Promise.race([secondPid, second]);
    let waiting = false;
    for (let attempt = 0; attempt < 30 && !waiting; attempt++) {
      const [row] = await db.$queryRaw`SELECT EXISTS (
        SELECT FROM pg_locks WHERE locktype = 'advisory' AND pid = ${pid} AND NOT granted
      ) AS waiting`;
      waiting = row.waiting;
      if (!waiting) await delay(30);
    }
    assert.equal(waiting, true, 'Second transaction must wait for the aggregate lock');
    releaseFirst();
    const [a, b] = await Promise.all([first, second]);
    assert.ok(b > a);
    await assert.rejects(insert(db, b), error => error.code === 'P2002');
    await assert.rejects(db.$executeRaw`INSERT INTO "OutboxEvent"
      (id,"aggregateType","aggregateId","aggregateVersion","eventType",payload)
      VALUES (${randomUUID()},'PRODUCT',${aggregateId},${b},'STORE_POLICY_PUBLISHED','{}')`,
    error => error.code === 'P2010' && error.meta?.code === '23514');
    await db.outboxEvent.updateMany({ where: { aggregateId }, data: { status: 'PROCESSED', processedAt: new Date() } });
    await db.outboxEvent.deleteMany({ where: { aggregateId, status: 'PROCESSED' } });
    const afterPrune = await db.$transaction(async tx => {
      const version = await allocate(tx);
      await insert(tx, version);
      return version;
    });
    assert.ok(afterPrune > b);
  } finally {
    releaseFirst();
    await Promise.allSettled([first, second]);
    await db.outboxEvent.deleteMany({ where: { aggregateId } });
  }
});
