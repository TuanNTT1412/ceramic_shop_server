const { z } = require('zod');
const { modelId, chatError } = require('./chat.client');

const identifier = z.uuid();
const title = z.string().trim().min(1).max(120);
const selectedModel = modelId.optional();
const create = z.strictObject({ title: title.optional(), selectedModel });
const patch = create.refine(value => Object.keys(value).length > 0, 'Cần ít nhất một trường để cập nhật.');
const turn = z.strictObject({ question: z.string().trim().min(1).max(1500), requestId: identifier });
const limit = z.enum(['']).optional().transform(() => 30).or(
  z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100)));
const before = z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number)
  .pipe(z.number().max(2147483647)).optional();
const conversationQuery = z.strictObject({ limit, cursor: identifier.optional() });
const messageQuery = z.strictObject({ limit, before });

function parse(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw chatError(400, 'CHAT_INVALID_REQUEST', 'Mã định danh hoặc tham số truy vấn chưa hợp lệ.');
  return parsed.data;
}

module.exports = { create, patch, turn, conversationQuery, messageQuery, identifier, parse };
