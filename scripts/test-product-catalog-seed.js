const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const { seedAttributes } = require('../prisma/seed-attributes');
const { runProductCatalogSeed, assertIsolated } = require('../prisma/seed-product-catalog');
const { catalog, catalogId } = require('../prisma/validate-product-catalog');

const databaseUrl = process.env.DATABASE_URL;
assertIsolated(databaseUrl);

test('product catalog rolls back atomically, preserves prior rows and never overwrites admin edits', async t => {
  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  let cleanup = async () => {};
  t.after(async () => {
    try { await cleanup(); } finally { await db.$disconnect(); }
  });
  await seedAttributes(db);
  const productIds = catalog.products.map(row => catalogId(row.key));
  const categoryIds = Object.keys(catalog.categories).map(key => catalogId('category/' + key));
  const categoryName = catalog.categories.hoa.name;
  assert.equal(await db.product.count({ where: { id: { in: productIds } } }), 0, 'Use a clean test catalog');
  assert.equal(await db.category.count({ where: { id: { in: categoryIds } } }), 0, 'Use a clean test catalog');
  let category = await db.category.findUnique({ where: { name: categoryName } });
  const ownsCategory = !category;
  if (!category) category = await db.category.create({ data: { name: categoryName } });
  const fixture = await db.product.create({ data: {
    categoryId: category.id, name: 'Prior catalog ' + randomUUID(),
    variants: { create: { variantName: 'Prior variant', price: 123, stockQuantity: 2,
      images: { create: { imageUrl: '/prior-test.webp', isPrimary: true } } } },
  } });
  cleanup = async () => {
    await db.outboxEvent.deleteMany({ where: { aggregateType: 'PRODUCT', aggregateId: { in: productIds } } });
    await db.product.deleteMany({ where: { id: { in: [...productIds, fixture.id] } } });
    await db.category.deleteMany({ where: { id: { in: categoryIds } } });
    if (ownsCategory) await db.category.delete({ where: { id: category.id } });
  };

  const snapshot = () => db.product.findMany({
    where: { id: { notIn: productIds } }, orderBy: { id: 'asc' },
    include: { variants: { orderBy: { id: 'asc' }, include: { images: { orderBy: { id: 'asc' } } } } },
  });
  const before = await snapshot();
  const reusedCategory = await db.category.findUnique({ where: { id: category.id } });
  const categoriesBefore = await db.category.count();
  const imagesBefore = await db.variantImage.count();
  const eventsBefore = await db.outboxEvent.count();
  const dryRun = await runProductCatalogSeed(db);
  assert.deepEqual([dryRun.categories.length, dryRun.products, dryRun.variants, dryRun.outboxEvents], [4, 35, 55, 35]);
  assert.equal(await db.category.count(), categoriesBefore);
  assert.equal(await db.variantImage.count(), imagesBefore);
  assert.equal(await db.outboxEvent.count(), eventsBefore);

  // Reject inserts on the test database only, after the first Product's nested rows have been written.
  await db.$executeRaw`ALTER TABLE "OutboxEvent" ADD CONSTRAINT "product_catalog_test_reject" CHECK (false) NOT VALID`;
  try {
    await assert.rejects(runProductCatalogSeed(db, { mode: 'apply-local', databaseUrl }), /product_catalog_test_reject/);
    assert.equal(await db.product.count({ where: { id: { in: productIds } } }), 0);
    assert.equal(await db.category.count(), categoriesBefore);
    assert.equal(await db.variantImage.count(), imagesBefore);
    assert.equal(await db.outboxEvent.count(), eventsBefore);
  } finally {
    await db.$executeRaw`ALTER TABLE "OutboxEvent" DROP CONSTRAINT "product_catalog_test_reject"`;
  }

  const seed = () => runProductCatalogSeed(db, { mode: 'apply-local', databaseUrl });
  const [one, two] = await Promise.all([seed(), seed()]);
  assert.deepEqual([one.products + two.products, one.variants + two.variants], [35, 55]);

  const rows = await db.product.findMany({
    where: { id: { in: productIds } },
    include: { category: true, attributeAssignments: { include: { value: { include: { attributeType: true } } } },
      variants: { include: { images: true, attributeAssignments: { include: { value: { include: { attributeType: true } } } } } } },
  });
  const rowById = new Map(rows.map(row => [row.id, row]));
  const groups = rows => Object.fromEntries([...new Set(rows.map(row => row.value.attributeType.code))].map(code => [
    code, rows.filter(row => row.value.attributeType.code === code).map(row => row.value.code).sort(),
  ]));
  const expectedGroups = attrs => Object.fromEntries(Object.entries(attrs).map(([code, values]) => [code, [...values].sort()]));
  for (const expected of catalog.products) {
    const actual = rowById.get(catalogId(expected.key));
    assert.equal(actual.category.name, catalog.categories[expected.category].name);
    assert.deepEqual([actual.widthCm, actual.heightCm, actual.depthCm], [expected.widthCm, expected.heightCm, expected.depthCm]);
    assert.deepEqual([actual.isActive, actual.isReturnable, actual.glbUrl, actual.aiProductCode], [false, false, null, null]);
    assert.deepEqual(groups(actual.attributeAssignments), expectedGroups(expected.attributes));
    assert.equal(actual.variants.length, expected.variants.length);
    for (const v of expected.variants) {
      const saved = actual.variants.find(row => row.id === catalogId(expected.key + '/' + v.key));
      assert.deepEqual([saved.variantName, saved.price, saved.stockQuantity], [v.variantName, v.price, v.stockQuantity]);
      assert.deepEqual(groups(saved.attributeAssignments), expectedGroups(v.attributes));
      assert.deepEqual(saved.images.map(img => [img.imageUrl, img.isPrimary, img.displayOrder]), [[catalog.imagePath, true, 0]]);
    }
  }

  const matching = color => db.productVariant.findMany({
    where: {
      price: { lte: 550000 }, stockQuantity: { gt: 0 },
      product: { id: { in: productIds }, attributeAssignments: { some: { value: { code: 'FLOWER_ARRANGEMENT', attributeType: { code: 'USAGE' } } } } },
      AND: [
        { attributeAssignments: { some: { value: { code: color, attributeType: { code: 'COLOR' } } } } },
        { attributeAssignments: { some: { value: { code: 'STONEWARE', attributeType: { code: 'CERAMIC_TYPE' } } } } },
      ],
    },
    select: { variantName: true },
  });
  assert.deepEqual(await matching('GREEN'), [{ variantName: 'Men ngọc xanh bóng' }]);
  assert.deepEqual(await matching('RED'), []);

  const events = await db.outboxEvent.findMany({ where: { aggregateType: 'PRODUCT', aggregateId: { in: productIds } } });
  assert.equal(events.length, 35);
  assert.equal(new Set(events.map(event => event.aggregateId)).size, 35);
  for (const event of events) {
    assert.equal(event.eventType, 'PRODUCT_CHANGED');
    assert.ok(event.aggregateVersion > 0n);
    assert.deepEqual(event.payload, { schemaVersion: 1, productId: event.aggregateId });
  }

  const productId = catalogId('binh-vai-tron');
  const variantId = catalogId('binh-vai-tron/v1');
  await db.product.update({ where: { id: productId }, data: { name: 'Edited by admin', isActive: true } });
  await db.productVariant.update({ where: { id: variantId }, data: { price: 777000, stockQuantity: 1 } });
  const after = await seed();
  assert.deepEqual([after.products, after.variants, after.skippedProducts, after.outboxEvents], [0, 0, 35, 0]);
  const editedProduct = await db.product.findUnique({ where: { id: productId } });
  assert.deepEqual([editedProduct.name, editedProduct.isActive], ['Edited by admin', true]);
  const editedVariant = await db.productVariant.findUnique({ where: { id: variantId } });
  assert.deepEqual([editedVariant.price, editedVariant.stockQuantity], [777000, 1]);
  assert.equal(await db.outboxEvent.count(), eventsBefore + 35);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await db.category.findUnique({ where: { id: category.id } }), reusedCategory);
});
