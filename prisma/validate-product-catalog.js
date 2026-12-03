const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { createHash } = require('node:crypto');
const { createProductSchema, createVariantSchema } = require('../src/modules/product/product.validation');

const catalog = require('./product-catalog.json');
const productFields = createProductSchema.omit({ initialVariant: true });
const variantFields = createVariantSchema.omit({ initialImage: true });

function normalizeName(name) {
  return name.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase();
}

// Preserve the original namespace so the catalog rename never changes existing IDs.
function catalogId(key) {
  const hash = createHash('sha256').update('ceramic-shop/product-demo/v1/' + key).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

async function verifyImage(path) {
  if (!/^\/images\/[\w-]+\.png$/.test(path)) throw new Error('Đường dẫn ảnh catalog không hợp lệ.');
  const file = await readFile(resolve(__dirname, '../../ceramic_shop_client/public', path.slice(1)));
  if (file.length < 33 || file.toString('hex', 0, 8) !== '89504e470d0a1a0a' || file.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Ảnh giữ chỗ phải là PNG hợp lệ.');
  }
}

function resolveGroups(types, scope, attributes, label) {
  for (const type of types.values()) {
    if (type.scope === scope && type.isRequired && !attributes[type.code]?.length) {
      throw new Error(`${label}: thiếu nhóm ${type.code}`);
    }
  }
  return Object.entries(attributes).map(([typeCode, codes]) => {
    const type = types.get(typeCode);
    if (!type || type.scope !== scope || !Array.isArray(codes) || codes.length === 0 ||
        new Set(codes).size !== codes.length || (type.cardinality === 'SINGLE' && codes.length !== 1)) {
      throw new Error(`${label}: nhóm ${typeCode} sai cấp, số lượng hoặc bị lặp`);
    }
    const valueIds = codes.map(code => {
      const value = type.values.find(item => item.code === code);
      if (!value?.isActive || value.scope !== scope || value.cardinality !== type.cardinality) {
        throw new Error(`${label}: ${typeCode}/${code} không tồn tại, sai định nghĩa hoặc đã ngừng dùng`);
      }
      return value.id;
    });
    return { typeCode, valueIds };
  });
}

function unique(set, key, message) {
  if (!key || set.has(key)) throw new Error(message + ': ' + key);
  set.add(key);
}

function resolveCatalog(types, dataset = catalog) {
  const keys = new Set(), names = new Set(), categoryNames = new Set();
  const namesByType = new Map(types.map(type => [type.code, type]));
  for (const category of Object.values(dataset.categories)) {
    unique(categoryNames, normalizeName(category.name), 'Trùng hoặc thiếu tên danh mục');
  }

  return dataset.products.map(({ key, category, variants, attributes, ...fields }) => {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(key) || !Object.hasOwn(dataset.categories, category) ||
        !variants.length || !fields.description?.trim() ||
        ![fields.widthCm, fields.heightCm, fields.depthCm].every(value => Number.isFinite(value) && value > 0)) {
      throw new Error('Thông tin sản phẩm thiếu hoặc không hợp lệ: ' + key);
    }
    unique(keys, key, 'Trùng mã sản phẩm');
    unique(names, normalizeName(fields.name), 'Trùng tên sản phẩm');
    const id = catalogId(key);
    const product = productFields.parse({
      ...fields, categoryId: id, isReturnable: false, glbUrl: null, aiProductCode: null,
      attributes: resolveGroups(namesByType, 'PRODUCT', attributes, key),
    });
    delete product.categoryId; // Category is resolved by name when planning the seed.

    const variantKeys = new Set(), variantNames = new Set(), combinations = new Set();
    const resolved = variants.map(({ key: variantKey, attributes: values, ...variant }) => {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(variantKey)) throw new Error(`${key}: mã biến thể không hợp lệ`);
      unique(variantKeys, variantKey, `${key}: trùng mã biến thể`);
      unique(variantNames, normalizeName(variant.variantName), `${key}: trùng tên biến thể`);
      unique(combinations, JSON.stringify(Object.entries(values).sort().map(([group, codes]) =>
        [group, [...codes].sort()])), `${key}: biến thể trùng tổ hợp thuộc tính`);

      const type = values.CERAMIC_TYPE?.[0];
      const material = values.MATERIAL ?? [];
      if ((type === 'BONE_CHINA') !== material.includes('BONE_ASH') ||
          (type === 'STONEWARE') !== material.includes('STONEWARE_CLAY') ||
          (material.includes('FIRECLAY') && type !== 'EARTHENWARE') ||
          (values.GLAZE?.includes('MEN_NGOC') && !values.COLOR?.includes('GREEN'))) {
        throw new Error(`${key}/${variantKey}: loại gốm, chất liệu, men hoặc màu không nhất quán với mẫu đã duyệt`);
      }
      // Zod covers the shared DTO fields. The seed image is a verified same-origin asset path.
      return {
        ...variantFields.parse({
          ...variant, attributes: resolveGroups(namesByType, 'VARIANT', values, key + '/' + variantKey),
        }),
        id: catalogId(key + '/' + variantKey),
      };
    });
    return { id, key, category, product, variants: resolved };
  });
}

module.exports = { catalog, catalogId, normalizeName, resolveCatalog, verifyImage };
