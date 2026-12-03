const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');

const database = new URL(process.env.DATABASE_URL || 'postgresql://invalid/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) || !database.pathname.endsWith('_test')) {
  throw new Error('Set DATABASE_URL to a dedicated local PostgreSQL database named *_test.');
}
process.env.JWT_ACCESS_SECRET = 'product-attribute-test-fixture';

const db = require('../src/config/db');
const routes = require('../src/routes');
const errorHandler = require('../src/middlewares/error.middleware');
const { seedAttributes } = require('../prisma/seed-attributes');

test('catalog routes enforce roles, assignment lifecycle and transactional outbox', async t => {
  await seedAttributes(db);
  const app = express();
  app.use(express.json());
  app.use('/api/v1', routes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const prefix = `http://127.0.0.1:${server.address().port}/api/v1`;
  const suffix = randomUUID();
  const actors = {};
  const ownedValueCode = `TEST_${suffix.replaceAll('-', '').toUpperCase()}`;
  let category;
  let managedCategory;
  let customValueId;
  let ids = [];
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    try {
      ids = category ? (await db.product.findMany({
        where: { categoryId: category.id }, select: { id: true },
      })).map(({ id }) => id) : [];
      await db.outboxEvent.deleteMany({ where: { aggregateType: 'PRODUCT', aggregateId: { in: ids } } });
      await db.outboxEvent.deleteMany({ where: { aggregateId: { in: [
        ...(managedCategory ? [`catalog:category:${managedCategory.id}`] : []),
        ...(customValueId ? [`catalog:attribute-value:${customValueId}`] : []),
      ] } } });
      if (managedCategory) await db.category.deleteMany({ where: { id: managedCategory.id } });
      if (category) await db.category.delete({ where: { id: category.id } });
      await db.attributeValue.deleteMany({ where: { code: ownedValueCode } });
      await db.user.deleteMany({ where: { id: { in: Object.values(actors) } } });
    } finally {
      await db.$disconnect();
    }
  });
  for (const role of ['ADMIN', 'STAFF', 'CUSTOMER']) {
    actors[role] = (await db.user.create({ data: {
      email: `${role}-${suffix}@example.test`, password: 'fixture', name: 'Fixture', role, emailVerified: true,
    } })).id;
  }
  category = await db.category.create({ data: { name: suffix } });

  async function call(path, { role = 'ADMIN', method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (role) headers.Authorization = `Bearer ${jwt.sign({ userId: actors[role], role }, process.env.JWT_ACCESS_SECRET)}`;
    const response = await fetch(prefix + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text };
  }
  function success(response, status = 200) {
    assert.equal(response.status, status, JSON.stringify(response.body));
    assert.equal(response.body.success, true);
    return response.body.data;
  }
  async function reject(path, options, status, code) {
    const response = await call(path, options);
    assert.equal(response.status, status, JSON.stringify(response.body));
    if (code) assert.equal(response.body.code, code);
  }
  const group = (typeCode, ...valueIds) => ({ typeCode, valueIds });
  const selected = (row, code) => row.attributes.find(item => item.typeCode === code)?.values.map(item => item.id);
  const allTypes = success(await call('/attributes/types', { role: 'STAFF' }));
  assert.equal(allTypes.length, 11);
  const value = (type, code) => allTypes.find(row => row.code === type).values.find(row => row.code === code).id;
  assert.equal(success(await call('/attributes/types?scope=VARIANT')).length, 6);
  await reject('/attributes/types', { role: null }, 401);
  await reject('/attributes/values', { role: 'CUSTOMER' }, 403);
  await reject('/attributes/types', { method: 'POST', body: {} }, 404);
  await reject('/attributes/types/STYLE', { method: 'PATCH', body: {} }, 404);
  const input = { typeCode: 'COLOR', code: ownedValueCode, displayName: 'Fixture', aliases: ['Fixture alias'] };
  await reject('/attributes/values', { method: 'POST', role: 'STAFF', body: input }, 403);
  const custom = success(await call('/attributes/values', { method: 'POST', body: input }), 201);
  customValueId = custom.id;
  const sharedEvents = (entity, entityId) => db.outboxEvent.findMany({
    where: { aggregateId: `catalog:${entity}:${entityId}` }, orderBy: { aggregateVersion: 'asc' },
  });
  assert.deepEqual((await sharedEvents('attribute-value', custom.id)).map(row => row.payload),
    [{ schemaVersion: 1, entity: 'attribute-value', entityId: custom.id }]);
  await reject('/attributes/values', { method: 'POST', body: input }, 409, 'ATTRIBUTE_VALUE_CODE_CONFLICT');
  await reject(`/attributes/values/${custom.id}`, { method: 'PATCH', body: { code: 'FORBIDDEN' } }, 400);

  const modern = value('STYLE', 'MODERN');
  const classic = value('STYLE', 'CLASSIC');
  const decor = value('USAGE', 'DECORATION');
  const white = value('COLOR', 'WHITE');
  const porcelain = value('CERAMIC_TYPE', 'PORCELAIN');
  const boneChina = value('CERAMIC_TYPE', 'BONE_CHINA');
  const product = success(await call('/products', { method: 'POST', role: 'STAFF', body: {
    name: 'Fixture', categoryId: category.id, attributes: [group('STYLE', modern), group('USAGE', decor)],
    initialVariant: {
      variantName: 'Fixture', price: 100, stockQuantity: 2,
      initialImage: { imageUrl: 'https://example.invalid/fixture.jpg' },
      attributes: [group('COLOR', custom.id, white), group('CERAMIC_TYPE', porcelain)],
    },
  } }), 201);
  const variant = product.variants[0];
  const productPath = `/products/${product.id}`;
  const variantPath = `/products/variants/${variant.id}`;
  const events = () => db.outboxEvent.findMany({
    where: { aggregateType: 'PRODUCT', aggregateId: product.id }, orderBy: { aggregateVersion: 'asc' },
  });
  const patch = (path, body) => call(path, { method: 'PATCH', role: 'STAFF', body });
  assert.equal((await events()).length, 1);
  assert.deepEqual(selected(success(await call(productPath)), 'STYLE'), [modern]);
  assert.deepEqual(new Set(selected(success(await call(variantPath)), 'COLOR')), new Set([custom.id, white]));

  await reject(productPath, { method: 'PATCH', body: { attributes: [group('COLOR', white)] } }, 400, 'ATTRIBUTE_SCOPE_MISMATCH');
  await reject(productPath, { method: 'PATCH', body: { attributes: [group('STYLE', decor)] } }, 400, 'ATTRIBUTE_GROUP_MISMATCH');
  await reject(variantPath, { method: 'PATCH', body: { attributes: [group('CERAMIC_TYPE', porcelain, boneChina)] } }, 400, 'ATTRIBUTE_CARDINALITY');
  await reject(variantPath, { method: 'PATCH', body: { attributes: [group('COLOR', white, white)] } }, 400);
  await reject(variantPath, { method: 'PATCH', body: { attributes: [group('COLOR', randomUUID())] } }, 400, 'ATTRIBUTE_VALUE_NOT_FOUND');
  assert.equal((await events()).length, 1);

  const update = success(await patch(productPath, { attributes: [group('STYLE', classic)] }));
  assert.deepEqual(selected(update, 'STYLE'), [classic]);
  assert.deepEqual(selected(update, 'USAGE'), [decor]);
  assert.equal((await events()).length, 2);
  const otherVariant = success(await call(productPath + '/variants', { method: 'POST', body: {
    variantName: 'Second fixture', price: 0, stockQuantity: 0, attributes: [group('COLOR', custom.id)],
    initialImage: { imageUrl: 'https://example.invalid/initial.jpg', isPrimary: true },
  } }), 201);
  assert.equal((await events()).length, 3);
  assert.deepEqual([otherVariant.price, otherVariant.stockQuantity, otherVariant.images.length], [0, 0, 1]);
  const secondImage = success(await call(`/products/variants/${otherVariant.id}/images`, { method: 'POST',
    body: { imageUrl: 'https://example.invalid/second.jpg', displayOrder: 1 } }), 201);
  success(await patch(`/products/images/${secondImage.id}`, { isPrimary: true }));
  success(await patch(`/products/images/${otherVariant.images[0].id}`, { displayOrder: 2 }));
  const reloaded = success(await call(`/products/variants/${otherVariant.id}`));
  assert.deepEqual(reloaded.images.map(img => [img.id, img.isPrimary, img.displayOrder]),
    [[secondImage.id, true, 1], [otherVariant.images[0].id, false, 2]]);
  success(await patch(variantPath, { price: 0, stockQuantity: 0 }));
  const updatedStock = success(await call(variantPath));
  assert.deepEqual([updatedStock.price, updatedStock.stockQuantity], [0, 0]);
  assert.equal((await events()).length, 3);

  const valuePath = `/attributes/values/${custom.id}`;
  success(await call(valuePath, { method: 'PATCH', body: { aliases: ['Alias only'] } }));
  assert.equal((await sharedEvents('attribute-value', custom.id)).length, 2);
  assert.equal((await events()).length, 3);
  success(await call(valuePath, { method: 'PATCH', body: { displayName: 'Renamed', aliases: ['Updated'] } }));
  assert.equal((await events()).length, 4, 'two variants of the same product produce one event');
  success(await call(valuePath, { method: 'PATCH', body: { isActive: false } }));
  assert.equal((await events()).length, 5);
  assert.equal(success(await call('/attributes/values?typeCode=COLOR')).some(row => row.id === custom.id), false);
  assert.equal(success(await call('/attributes/values?typeCode=COLOR&includeInactive=true')).some(row => row.id === custom.id), true);
  assert.deepEqual(selected(success(await call(variantPath)), 'COLOR'), [white]);
  const adminList = success(await call(`/products/admin?categoryId=${category.id}`, { role: 'STAFF' }));
  assert.equal(adminList.products[0].variants.find(row => row.id === variant.id).attributes
    .find(row => row.typeCode === 'COLOR').values.find(row => row.id === custom.id).isActive, false);
  success(await patch(variantPath, { attributes: [group('COLOR', custom.id, white)] }));
  assert.equal((await events()).length, 5, 'retaining an existing inactive assignment is a no-op');
  success(await patch(`/products/variants/${otherVariant.id}`, { attributes: [group('COLOR')] }));
  await reject(`/products/variants/${otherVariant.id}`, { method: 'PATCH', body: {
    attributes: [group('COLOR', custom.id)],
  } }, 409, 'ATTRIBUTE_VALUE_INACTIVE');
  success(await call(valuePath, { method: 'PATCH', body: { isActive: true } }));
  assert.equal((await events()).length, 7);

  await db.$executeRaw`ALTER TABLE "OutboxEvent" ADD CONSTRAINT "attribute_api_test_reject_event" CHECK (false) NOT VALID`;
  try {
    await reject(productPath, { method: 'PATCH', body: { name: 'Rollback', attributes: [group('STYLE')] } }, 500);
    const unchanged = success(await call(productPath));
    assert.equal(unchanged.name, product.name);
    assert.deepEqual(selected(unchanged, 'STYLE'), [classic]);
    assert.equal((await events()).length, 7);
  } finally {
    await db.$executeRaw`ALTER TABLE "OutboxEvent" DROP CONSTRAINT "attribute_api_test_reject_event"`;
  }

  const results = await Promise.all([
    patch(productPath, { description: 'Concurrent product update' }),
    patch(variantPath, { variantName: 'Concurrent variant update' }),
  ]);
  results.forEach(result => success(result));
  success(await patch(productPath, { attributes: [group('STYLE')] }));
  const withoutStyle = success(await call(productPath));
  assert.equal(selected(withoutStyle, 'STYLE'), undefined);
  assert.deepEqual(selected(withoutStyle, 'USAGE'), [decor]);
  success(await patch(productPath, { isActive: false }));
  await reject(productPath, { role: null }, 404);
  await reject(variantPath, { role: null }, 404);
  const recorded = await events();
  assert.equal(recorded.length, 11);
  assert.ok(recorded.every((event, i) => event.eventType === 'PRODUCT_CHANGED' &&
    event.payload.productId === product.id && (!i || event.aggregateVersion > recorded[i - 1].aggregateVersion)));

  managedCategory = success(await call('/categories', { method: 'POST', body: { name: `Managed ${suffix}` } }), 201);
  const categoryPath = `/categories/${managedCategory.id}`;
  assert.equal((await sharedEvents('category', managedCategory.id)).length, 1);
  success(await call(categoryPath, { method: 'PUT', body: { description: 'Description only' } }));
  assert.equal((await sharedEvents('category', managedCategory.id)).length, 1);
  success(await call(categoryPath, { method: 'PUT', body: { name: `Renamed ${suffix}` } }));
  success(await call(categoryPath, { method: 'DELETE' }));
  assert.equal((await sharedEvents('category', managedCategory.id)).length, 3);
});
