const { Prisma } = require('@prisma/client');
const prisma = require('../../config/db');
const { allocateProductVersion, recordProductChange, recordCatalogChange } = require('../product/product-outbox');

const valueOrder = [{ displayName: 'asc' }, { code: 'asc' }];
const assignmentTables = {
  PRODUCT: ['productAttributeAssignment', 'productId'],
  VARIANT: ['variantAttributeAssignment', 'variantId'],
};

function attributeError(status, appCode, message) {
  return Object.assign(new Error(message), { status, appCode });
}

function listTypes({ scope, includeInactive }) {
  return prisma.attributeType.findMany({
    where: { scope },
    orderBy: { code: 'asc' },
    include: { values: { where: includeInactive ? {} : { isActive: true }, orderBy: valueOrder } },
  });
}

function listValues({ scope, typeCode, includeInactive }) {
  return prisma.attributeValue.findMany({
    where: { isActive: includeInactive ? undefined : true, attributeType: { scope, code: typeCode } },
    orderBy: valueOrder,
  });
}

async function createValue({ typeCode, ...data }) {
  try {
    return await prisma.$transaction(async tx => {
      const type = await tx.attributeType.findUnique({ where: { code: typeCode } });
      if (!type) throw attributeError(404, 'ATTRIBUTE_TYPE_NOT_FOUND', 'Không tìm thấy nhóm thuộc tính');
      const value = await tx.attributeValue.create({
        data: { ...data, attributeTypeId: type.id, scope: type.scope, cardinality: type.cardinality },
      });
      await recordCatalogChange(tx, 'attribute-value', value.id);
      return value;
    });
  } catch (error) {
    if (error.code === 'P2002') throw attributeError(409, 'ATTRIBUTE_VALUE_CODE_CONFLICT', 'Mã giá trị đã tồn tại trong nhóm');
    throw error;
  }
}

async function updateValue(id, data) {
  return prisma.$transaction(async tx => {
    const [value] = await tx.$queryRaw`SELECT * FROM "AttributeValue" WHERE id = ${id} FOR UPDATE`;
    if (!value) throw attributeError(404, 'ATTRIBUTE_VALUE_NOT_FOUND', 'Không tìm thấy giá trị thuộc tính');
    const nameChanged = data.displayName !== undefined && data.displayName !== value.displayName;
    const activityChanged = data.isActive !== undefined && data.isActive !== value.isActive;
    const aliasesChanged = data.aliases !== undefined && JSON.stringify(data.aliases) !== JSON.stringify(value.aliases);
    if (!nameChanged && !activityChanged && !aliasesChanged) return value;

    const affectsProjection = activityChanged || (value.isActive && nameChanged);
    const products = affectsProjection ? await tx.$queryRaw`
      SELECT "productId" FROM "ProductAttributeAssignment" WHERE "attributeValueId" = ${id}
      UNION
      SELECT v."productId" FROM "VariantAttributeAssignment" a
      JOIN "ProductVariant" v ON v.id = a."variantId" WHERE a."attributeValueId" = ${id}
      ORDER BY "productId"
    ` : [];
    // Assignment writers lock requested values before locking their Product aggregate.
    const updated = await tx.attributeValue.update({ where: { id }, data });
    for (const { productId } of products) {
      const version = await allocateProductVersion(tx, productId);
      await recordProductChange(tx, productId, version);
    }
    await recordCatalogChange(tx, 'attribute-value', id);
    return updated;
  });
}

async function prepareAssignments(tx, scope, groups, { creating = false } = {}) {
  if (!creating && !groups?.length) return [];
  const types = await tx.attributeType.findMany({
    where: { OR: [
      { code: { in: (groups ?? []).map(group => group.typeCode) } },
      ...(creating ? [{ scope, isRequired: true }] : []),
    ] },
  });
  const byCode = new Map(types.map(type => [type.code, type]));
  const requested = new Set((groups ?? []).map(group => group.typeCode));
  if (creating && types.some(type => type.scope === scope && type.isRequired && !requested.has(type.code))) {
    throw attributeError(400, 'ATTRIBUTE_REQUIRED', 'Thiếu nhóm thuộc tính bắt buộc');
  }

  const ids = [...new Set((groups ?? []).flatMap(group => group.valueIds))];
  // Lock in the same order for concurrent requests and read isActive after obtaining the lock.
  const values = ids.length ? await tx.$queryRaw`
    SELECT id, "attributeTypeId", scope, cardinality, "isActive"
    FROM "AttributeValue" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE
  ` : [];
  const byId = new Map(values.map(value => [value.id, value]));
  return (groups ?? []).map(({ typeCode, valueIds }) => {
    const type = byCode.get(typeCode);
    if (!type) throw attributeError(400, 'ATTRIBUTE_TYPE_NOT_FOUND', 'Không tìm thấy nhóm thuộc tính');
    if (type.scope !== scope) throw attributeError(400, 'ATTRIBUTE_SCOPE_MISMATCH', 'Nhóm thuộc tính sai cấp');
    if (type.cardinality === 'SINGLE' && valueIds.length > 1) {
      throw attributeError(400, 'ATTRIBUTE_CARDINALITY', 'Nhóm SINGLE chỉ nhận một giá trị');
    }
    if (type.isRequired && !valueIds.length) throw attributeError(400, 'ATTRIBUTE_REQUIRED', 'Nhóm thuộc tính bắt buộc');
    const selected = valueIds.map(id => {
      const value = byId.get(id);
      if (!value) throw attributeError(400, 'ATTRIBUTE_VALUE_NOT_FOUND', 'Không tìm thấy giá trị thuộc tính');
      if (value.scope !== scope) throw attributeError(400, 'ATTRIBUTE_SCOPE_MISMATCH', 'Giá trị thuộc tính sai cấp');
      if (value.attributeTypeId !== type.id) {
        throw attributeError(400, 'ATTRIBUTE_GROUP_MISMATCH', 'Giá trị không thuộc nhóm đã gửi');
      }
      return value;
    });
    return { type, selected };
  });
}

async function applyAssignments(tx, scope, ownerId, groups) {
  if (!groups.length) return false;
  const [table, ownerColumn] = assignmentTables[scope];
  const model = tx[table];
  const owner = { [ownerColumn]: ownerId };
  const existing = await model.findMany({
    where: { ...owner, attributeTypeId: { in: groups.map(group => group.type.id) } },
    select: { attributeValueId: true, attributeTypeId: true },
  });
  const toRemove = [];
  const toAdd = [];
  for (const { type, selected } of groups) {
    const current = new Set(existing.filter(row => row.attributeTypeId === type.id).map(row => row.attributeValueId));
    const wanted = new Set(selected.map(value => value.id));
    toRemove.push(...[...current].filter(id => !wanted.has(id)));
    for (const value of selected) {
      if (current.has(value.id)) continue;
      if (!value.isActive) throw attributeError(409, 'ATTRIBUTE_VALUE_INACTIVE', 'Giá trị đã ngừng sử dụng');
      toAdd.push({
        ...owner, attributeValueId: value.id, attributeTypeId: type.id, scope, cardinality: type.cardinality,
      });
    }
  }
  if (toRemove.length) await model.deleteMany({ where: { ...owner, attributeValueId: { in: toRemove } } });
  if (toAdd.length) await model.createMany({ data: toAdd });
  return Boolean(toRemove.length || toAdd.length);
}

function selectAssignments(activeOnly = false) {
  return {
    where: activeOnly ? { value: { isActive: true } } : {},
    select: { value: { include: { attributeType: true } } },
  };
}

function withAttributes({ attributeAssignments, variants, ...row }) {
  const groups = new Map();
  for (const assignment of attributeAssignments) {
    const { attributeType, ...value } = assignment.value;
    if (!groups.has(attributeType.code)) {
      groups.set(attributeType.code, {
        typeCode: attributeType.code, displayName: attributeType.displayName,
        scope: attributeType.scope, cardinality: attributeType.cardinality,
        isRequired: attributeType.isRequired, values: [],
      });
    }
    groups.get(attributeType.code).values.push(value);
  }
  const attributes = [...groups.values()].sort((a, b) => a.typeCode.localeCompare(b.typeCode));
  for (const group of attributes) group.values.sort((a, b) => a.code.localeCompare(b.code));
  return { ...row, ...(variants ? { variants: variants.map(withAttributes) } : {}), attributes };
}

module.exports = { listTypes, listValues, createValue, updateValue, attributeError,
  prepareAssignments, applyAssignments, selectAssignments, withAttributes };
