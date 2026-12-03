const { z } = require('zod');

const code = z.string().trim().max(64).regex(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/, 'Mã chính sách không hợp lệ');
const markdown = z.string().trim().min(1, 'Nội dung bản nháp không được để trống').max(50000);

const createPolicy = z.strictObject({
  code,
  title: z.string().trim().min(1).max(200),
  draftContent: markdown,
});
const saveDraft = z.strictObject({ draftContent: markdown });

module.exports = { code, markdown, createPolicy, saveDraft };
