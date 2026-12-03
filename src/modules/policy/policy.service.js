const prisma = require('../../config/db');
const { markdown } = require('./policy.validation');

const publicFields = { code: true, title: true, content: true, publishedAt: true };

function policyError(status, appCode, message) {
  return Object.assign(new Error(message), { status, appCode });
}

function requirePolicy(row) {
  if (!row) throw policyError(404, 'POLICY_NOT_FOUND', 'Không tìm thấy chính sách');
  return row;
}

function listPublished() {
  return prisma.storePolicy.findMany({ where: { isActive: true }, select: publicFields, orderBy: { code: 'asc' } });
}

async function getPublished(code) {
  return requirePolicy(await prisma.storePolicy.findUnique({ where: { code, isActive: true }, select: publicFields }));
}

function listPolicies() {
  return prisma.storePolicy.findMany({ orderBy: { code: 'asc' } });
}

async function getPolicy(code) {
  return requirePolicy(await prisma.storePolicy.findUnique({ where: { code } }));
}

async function createPolicy(data) {
  try {
    return await prisma.storePolicy.create({ data });
  } catch (error) {
    if (error.code === 'P2002') throw policyError(409, 'POLICY_CODE_CONFLICT', 'Mã chính sách đã tồn tại');
    throw error;
  }
}

async function saveDraft(code, draftContent) {
  try {
    return await prisma.storePolicy.update({ where: { code }, data: { draftContent } });
  } catch (error) {
    if (error.code === 'P2025') requirePolicy(null);
    throw error;
  }
}

async function lockPolicy(tx, code) {
  const [row] = await tx.$queryRaw`SELECT * FROM public."StorePolicy" WHERE code = ${code} FOR UPDATE`;
  return requirePolicy(row);
}

async function recordPublication(tx, policy) {
  const [{ version }] = await tx.$queryRaw`
    SELECT public.allocate_outbox_version('STORE_POLICY'::public."OutboxAggregateType", ${policy.id}) AS version
  `;
  await tx.outboxEvent.create({
    data: {
      aggregateType: 'STORE_POLICY',
      aggregateId: policy.id,
      aggregateVersion: version,
      eventType: policy.isActive ? 'STORE_POLICY_PUBLISHED' : 'STORE_POLICY_WITHDRAWN',
      payload: { schemaVersion: 1, policyId: policy.id, code: policy.code },
    },
  });
}

// Also used by the seed, which supplies the public edition independently of the next draft.
async function publish(tx, policy, content = policy.draftContent ?? policy.content, draftContent = null) {
  const parsed = markdown.safeParse(content);
  if (!parsed.success) {
    throw policyError(400, 'POLICY_CONTENT_INVALID', 'Cần nội dung chính sách hợp lệ để công bố');
  }
  const changed = !policy.isActive || policy.content !== parsed.data;
  if (!changed && policy.draftContent === draftContent) return policy;
  const updated = await tx.storePolicy.update({
    where: { id: policy.id },
    data: { content: parsed.data, draftContent, isActive: true, ...(changed && { publishedAt: new Date() }) },
  });
  if (changed) await recordPublication(tx, updated);
  return updated;
}

function publishPolicy(code) {
  return prisma.$transaction(async tx => publish(tx, await lockPolicy(tx, code)));
}

function withdrawPolicy(code) {
  return prisma.$transaction(async tx => {
    const policy = await lockPolicy(tx, code);
    if (!policy.isActive) return policy;
    const updated = await tx.storePolicy.update({ where: { id: policy.id }, data: { isActive: false } });
    await recordPublication(tx, updated);
    return updated;
  });
}

module.exports = {
  listPublished, getPublished, listPolicies, getPolicy, createPolicy, saveDraft, publishPolicy, withdrawPolicy, publish,
};
