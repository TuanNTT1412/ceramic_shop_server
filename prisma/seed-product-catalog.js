const suppliedDatabaseUrl = process.env.DATABASE_URL;
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { PrismaClient } = require('@prisma/client');
const dotenv = require('dotenv');
const { prepareAssignments, applyAssignments } = require('../src/modules/attribute/attribute.service');
const { allocateProductVersion, recordProductChange } = require('../src/modules/product/product-outbox');
const { catalog, catalogId, normalizeName, resolveCatalog, verifyImage } = require('./validate-product-catalog');

function assertIsolated(databaseUrl) {
  const url = new URL(databaseUrl || 'postgresql://invalid/');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/[a-z0-9_]+_test$/i.test(url.pathname) ||
      [...url.searchParams.keys()].some(key => ['host', 'hostaddr', 'service'].includes(key.toLowerCase()))) {
    throw new Error('Chế độ local yêu cầu PostgreSQL loopback với database *_test.');
  }
}

function neonTarget(url) {
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname.endsWith('.neon.tech') ||
      [...url.searchParams.keys()].some(key => ['host', 'hostaddr', 'service'].includes(key.toLowerCase()))) {
    throw new Error('Chế độ Neon yêu cầu DATABASE_URL của Backend trỏ trực tiếp tới endpoint Neon.');
  }
  return createHash('sha256').update(url.hostname + '/' + decodeURIComponent(url.pathname.slice(1))).digest('hex');
}

async function catalogCounts(tx) {
  const [products, variants, categories, images, types, values] = await Promise.all([
    tx.product.count(), tx.productVariant.count(), tx.category.count(), tx.variantImage.count(),
    tx.attributeType.count(), tx.attributeValue.count(),
  ]);
  return { products, variants, categories, images, types, values };
}

async function planCatalog(tx) {
  const [types, existingProducts, existingCategories] = await Promise.all([
    tx.attributeType.findMany({ include: { values: true } }),
    tx.product.findMany({ select: { id: true, name: true } }),
    tx.category.findMany({ select: { id: true, name: true } }),
  ]);
  const ids = new Set(existingProducts.map(row => row.id));
  const names = new Set(existingProducts.map(row => normalizeName(row.name)));
  const products = catalog.products.filter(row => !ids.has(catalogId(row.key)));
  const pending = resolveCatalog(types, { ...catalog, products });
  const categories = new Map();
  for (const { product, key, category } of pending) {
    if (names.has(normalizeName(product.name))) throw new Error('Sản phẩm trùng tên ngoài bộ seed: ' + key);
    if (categories.has(category)) continue;
    const proposed = catalog.categories[category];
    const id = catalogId('category/' + category);
    const matches = existingCategories.filter(row => normalizeName(row.name) === normalizeName(proposed.name));
    const seeded = existingCategories.find(row => row.id === id);
    if (matches.length > 1 || (seeded && matches.some(row => row.id !== seeded.id))) {
      throw new Error('Danh mục có nhiều kết quả: ' + proposed.name);
    }
    const existing = seeded ?? matches[0];
    if (!existing && proposed.reuse) throw new Error('Thiếu danh mục cần tái sử dụng: ' + proposed.name);
    categories.set(category, existing ? { id: existing.id } : { id, create: proposed });
  }
  return { pending, categories, skipped: catalog.products.length - pending.length };
}

async function runProductCatalogSeed(prisma, { mode = 'dry-run', databaseUrl, expectedTarget } = {}) {
  if (!['dry-run', 'apply-local', 'apply-neon'].includes(mode)) throw new Error('Chế độ seed không hợp lệ.');
  const apply = mode !== 'dry-run';
  const isNeon = mode === 'apply-neon';
  if (mode === 'apply-local') assertIsolated(databaseUrl);
  const url = databaseUrl ? new URL(databaseUrl) : null;
  const target = url?.hostname.endsWith('.neon.tech') ? neonTarget(url) : null;
  if (isNeon && (!target || target !== expectedTarget)) {
    throw new Error('Mã đích Neon không khớp với kết quả dry-run.');
  }
  await verifyImage(catalog.imagePath);
  return prisma.$transaction(async tx => {
    if (apply) {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext('ceramic-shop/product-demo/v1'))) AS guard`;
    } else {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    }
    if (target) {
      const [connection] = await tx.$queryRaw`SELECT current_database() AS database, current_schema() AS schema`;
      if (connection.database !== decodeURIComponent(url.pathname.slice(1)) || connection.schema !== 'public') {
        throw new Error('Database hoặc schema PostgreSQL không khớp cấu hình Backend.');
      }
    }
    const { pending, categories, skipped } = await planCatalog(tx);
    const before = await catalogCounts(tx);
    const summary = {
      mode,
      ...(target ? { target } : {}),
      before,
      categories: [...categories.values()].flatMap(row => row.create ? [row.create.name] : []),
      products: pending.length,
      variants: pending.reduce((count, row) => count + row.variants.length, 0),
      skippedProducts: skipped,
      outboxEvents: pending.length,
      isActive: false,
    };
    if (!apply) return summary;
    if (isNeon && pending.length &&
        (skipped !== 0 || before.products !== 21 || before.variants !== 21 || before.categories !== 2 ||
         before.images !== 134 || before.types !== 11 || before.values !== 42 ||
         summary.products !== 35 || summary.variants !== 55 || summary.categories.length !== 4)) {
      throw new Error('Catalog Neon không khớp mốc đã xác minh cho 11B.');
    }

    for (const { id, create } of categories.values()) {
      if (create) await tx.category.create({ data: { id, name: create.name, description: create.description } });
    }
    for (const row of pending) {
      const { attributes, ...product } = row.product;
      const productGroups = await prepareAssignments(tx, 'PRODUCT', attributes, { creating: true });
      const version = await allocateProductVersion(tx, row.id);
      await tx.product.create({
        data: {
          ...product, id: row.id, categoryId: categories.get(row.category).id, isActive: false,
          variants: { create: row.variants.map(({ attributes: _attributes, ...variant }) => ({
            ...variant, images: { create: { imageUrl: catalog.imagePath, isPrimary: true, displayOrder: 0 } },
          })) },
        },
      });
      await applyAssignments(tx, 'PRODUCT', row.id, productGroups);
      for (const variant of row.variants) {
        const groups = await prepareAssignments(tx, 'VARIANT', variant.attributes, { creating: true });
        await applyAssignments(tx, 'VARIANT', variant.id, groups);
      }
      await recordProductChange(tx, row.id, version);
    }
    return { ...summary, after: await catalogCounts(tx) };
  }, { timeout: 60000 });
}

async function main() {
  const [flag = '--dry-run', expectedTarget, ...extra] = process.argv.slice(2);
  if (extra.length || !['--dry-run', '--apply-local', '--apply-neon'].includes(flag) ||
      (flag === '--apply-neon' ? !/^[a-f0-9]{64}$/.test(expectedTarget ?? '') : expectedTarget !== undefined)) {
    throw new Error('Cách chạy: npm run seed:catalog -- [--dry-run | --apply-local | --apply-neon <mã đích từ dry-run>]');
  }
  const mode = flag.slice(2);
  const backendUrl = mode === 'apply-local' ? undefined
    : dotenv.parse(readFileSync(resolve(__dirname, '../.env'))).DATABASE_URL;
  const databaseUrl = suppliedDatabaseUrl ?? backendUrl;
  if (!databaseUrl) throw new Error('Thiếu DATABASE_URL.');
  if (mode === 'apply-neon' && databaseUrl !== backendUrl) {
    throw new Error('DATABASE_URL phải khớp cấu hình .env của Backend khi seed Neon.');
  }
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    console.log(JSON.stringify(await runProductCatalogSeed(prisma, { mode, databaseUrl, expectedTarget }), null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch(error => {
    // Prisma connection errors can contain connection details.
    console.error(error.code || (error.name === 'Error' ? error.message : error.name));
    process.exitCode = 1;
  });
}

module.exports = { runProductCatalogSeed, assertIsolated };
