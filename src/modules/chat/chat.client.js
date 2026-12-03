const { z } = require('zod');

function chatError(status, appCode, message) {
  return Object.assign(new Error(message), { status, appCode });
}

const googleId = /^gemini-[a-z0-9][a-z0-9.-]*$/;
const openRouterId = /^[a-z0-9][a-z0-9.-]*\/[a-z0-9][a-z0-9.-]*:free$/;
const providerModelIds = { Google: googleId, Groq: /^openai\/gpt-oss-(20|120)b$/, OpenRouter: openRouterId };
const modelId = z.string().max(120).refine(id => Object.values(providerModelIds).some(pattern => pattern.test(id)));
const models = z.array(z.object({
  id: modelId, name: z.string(), enabled: z.boolean(), provider: z.enum(['Google', 'Groq', 'OpenRouter']), default: z.boolean(),
})).min(1).max(6);

const citation = z.object({
  id: z.string(), type: z.enum(['knowledge', 'policy', 'product']),
  title: z.string().nullish(), url: z.string().nullish(), source: z.string().optional(),
  sourceId: z.string().optional(), chunkId: z.string().optional(), heading: z.array(z.string()).optional(),
  locator: z.json().optional(), scope: z.json().optional(), answerConstraints: z.array(z.string()).optional(),
  claimId: z.string().optional(), policyCode: z.string().optional(), publishedAt: z.string().optional(),
  productId: z.string().optional(), variantId: z.string().optional(),
});
const product = z.object({
  productId: z.string(), variantId: z.string(), productName: z.string(), variantName: z.string(),
  description: z.string().nullable(), categoryId: z.string(), category: z.string(),
  price: z.number().int().nonnegative(), stockQuantity: z.number().int().nonnegative(),
  inStock: z.boolean(), currency: z.literal('VND'), imageUrl: z.string().nullable(),
  url: z.string(), widthCm: z.number().nullable(), heightCm: z.number().nullable(), depthCm: z.number().nullable(),
  attributes: z.array(z.object({ type: z.string(), code: z.string(), name: z.string(), scope: z.enum(['PRODUCT', 'VARIANT']) })),
});
const reply = z.object({
  answer: z.string().trim().min(1).max(30000),
  citations: z.array(citation).max(18),
  products: z.array(product).max(3),
  requestedModel: modelId, usedModel: modelId.nullable(),
  conversationState: z.record(z.string(), z.json()),
  status: z.enum(['ok', 'greeting', 'out_of_scope', 'no_evidence', 'unpublished_policy',
    'no_matching_product', 'needs_clarification', 'generation_unavailable', 'invalid_model']),
  clarification: z.array(z.string()).max(15), warnings: z.array(z.string()).max(15),
});

function timeoutMs() {
  const value = Number(process.env.CHATBOT_REQUEST_TIMEOUT_MS || 115000);
  if (!Number.isInteger(value) || value < 5000 || value > 310000) {
    throw chatError(503, 'CHATBOT_NOT_CONFIGURED', 'Cấu hình thời gian chờ chatbot chưa hợp lệ.');
  }
  return value;
}

function providerError(reason) {
  switch (reason) {
    case 'not_configured':
    case 'invalid_configuration':
    case 'invalid_provider':
      return chatError(503, 'CHATBOT_NOT_CONFIGURED', 'Cấu hình dịch vụ AI chưa đầy đủ hoặc chưa hợp lệ.');
    case 'rate_limited':
      return chatError(503, 'CHATBOT_RATE_LIMITED', 'Model đang giới hạn lượt gọi. Bạn có thể gửi lại sau.');
    case 'model_unavailable':
      return chatError(503, 'CHATBOT_MODEL_UNAVAILABLE', 'Model đang không khả dụng.');
    case 'timeout':
      return chatError(504, 'CHATBOT_TIMEOUT', 'Dịch vụ AI phản hồi quá lâu. Bạn có thể gửi lại.');
    case 'provider_busy':
      return chatError(503, 'CHATBOT_BUSY', 'Dịch vụ AI đang quá tải. Bạn có thể gửi lại sau.');
    case 'input_too_large':
      return chatError(400, 'CHATBOT_INPUT_TOO_LARGE', 'Nội dung vượt giới hạn của model. Bạn có thể thử câu hỏi ngắn hơn.');
    case 'output_truncated':
      return chatError(422, 'CHATBOT_OUTPUT_TRUNCATED', 'Câu trả lời vượt giới hạn của model. Bạn có thể thử câu hỏi hẹp hơn.');
    case 'authentication_failed':
    case 'access_denied':
      return chatError(503, 'CHATBOT_PROVIDER_AUTH_FAILED', 'Dịch vụ AI từ chối xác thực hoặc quyền truy cập.');
    case 'provider_unavailable':
      return chatError(502, 'CHATBOT_UNAVAILABLE', 'Hiện chưa kết nối được với dịch vụ AI.');
    default:
      return chatError(502, 'CHATBOT_GENERATION_FAILED', 'Dịch vụ AI chưa xử lý được yêu cầu. Bạn có thể gửi lại.');
  }
}

async function request(path, schema, body) {
  const secret = process.env.CHATBOT_INTERNAL_SECRET;
  let base;
  try {
    base = new URL(process.env.CHATBOT_SERVICE_URL || 'http://127.0.0.1:8019');
  } catch {
    throw chatError(503, 'CHATBOT_NOT_CONFIGURED', 'Cấu hình chatbot chưa hợp lệ.');
  }
  if (!secret || secret.length < 32 || !['http:', 'https:'].includes(base.protocol)
      || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw chatError(503, 'CHATBOT_NOT_CONFIGURED', 'Cấu hình chatbot chưa hợp lệ.');
  }
  const duration = body ? timeoutMs() : Math.min(5000, timeoutMs());
  const signal = AbortSignal.timeout(duration);
  let response;
  let data;
  try {
    response = await fetch(new URL(path, base), {
      method: body ? 'POST' : 'GET', redirect: 'error', signal,
      headers: { 'X-Chatbot-Secret': secret, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.ok) data = await response.json();
    else if (response.status === 422 || response.status === 503) {
      data = await response.json().catch(() => null);
    } else await response.body?.cancel();
  } catch {
    if (signal.aborted) throw chatError(504, 'CHATBOT_TIMEOUT', 'Chatbot phản hồi quá lâu. Bạn có thể gửi lại.');
    throw chatError(502, 'CHATBOT_UNAVAILABLE', 'Hiện chưa kết nối được với chatbot.');
  }
  if (response.status === 504) throw chatError(504, 'CHATBOT_TIMEOUT', 'Chatbot phản hồi quá lâu. Bạn có thể gửi lại.');
  if (response.status === 422 && data?.detail === 'invalid_model') {
    throw chatError(400, 'CHAT_INVALID_MODEL', 'Hãy chọn model khả dụng cho cuộc trò chuyện và gửi lại.');
  }
  if (response.status === 503) {
    if (data?.detail && data.detail !== 'chatbot_busy') throw providerError(data.detail);
    throw chatError(503, 'CHATBOT_BUSY', 'Chatbot đang bận. Bạn có thể gửi lại.');
  }
  if (!response.ok) throw chatError(502, 'CHATBOT_UNAVAILABLE', 'Dịch vụ chatbot chưa xử lý được yêu cầu.');
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw chatError(502, 'CHATBOT_INVALID_RESPONSE', 'Phản hồi chatbot chưa hợp lệ.');
  return parsed.data;
}

async function listModels() {
  const data = await request('/internal/models', models);
  const oneProvider = data.every(model => model.provider === data[0].provider &&
    providerModelIds[model.provider].test(model.id));
  if (!oneProvider || new Set(data.map(model => model.id)).size !== data.length ||
      data.filter(model => model.enabled && model.default).length !== 1) {
    throw chatError(502, 'CHATBOT_INVALID_RESPONSE', 'Chưa xác định được model chatbot mặc định.');
  }
  return data;
}

async function ask(question, model, conversation) {
  const data = await request('/internal/chat', reply, { question, model, conversation });
  if (data.status === 'generation_unavailable') {
    throw providerError(data.warnings[0]);
  }
  if (data.status === 'invalid_model' || data.requestedModel !== model
      || Buffer.byteLength(JSON.stringify(data.conversationState)) > 115 * 1024) {
    throw chatError(502, 'CHATBOT_INVALID_RESPONSE', 'Phản hồi chatbot chưa hợp lệ.');
  }
  return data;
}

module.exports = { ask, listModels, timeoutMs, modelId, chatError };
