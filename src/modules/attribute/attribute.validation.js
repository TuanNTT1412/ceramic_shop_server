const { z } = require('zod');

const code = z.string().trim().min(1).max(64).regex(/^[A-Z][A-Z0-9_]*$/);
const displayName = z.string().trim().min(1).max(160);
const aliases = z.array(z.string().trim().min(1).max(160)).max(30)
  .refine(values => new Set(values.map(value => value.toLowerCase())).size === values.length,
    'Alias không được trùng');
const browseFields = {
  scope: z.enum(['PRODUCT', 'VARIANT']).optional(),
  includeInactive: z.enum(['true', 'false']).optional().transform(value => value === 'true'),
};
const browseTypes = z.strictObject(browseFields);
const browseValues = z.strictObject({ ...browseFields, typeCode: code.optional() });
const createValue = z.strictObject({ typeCode: code, code, displayName, aliases: aliases.default([]) });
const updateValue = z.strictObject({
  displayName: displayName.optional(),
  aliases: aliases.optional(),
  isActive: z.boolean().optional(),
}).refine(data => Object.keys(data).length > 0, 'Cần ít nhất một trường để cập nhật');
const attributes = z.array(z.strictObject({
  typeCode: code,
  valueIds: z.array(z.string().uuid()).max(100).refine(ids => new Set(ids).size === ids.length,
    'ID giá trị không được trùng'),
})).max(50).refine(groups => new Set(groups.map(group => group.typeCode)).size === groups.length,
  'Nhóm thuộc tính không được trùng').optional();

module.exports = { browseTypes, browseValues, createValue, updateValue, attributes };
