const service = require('./policy.service');
const { code } = require('./policy.validation');

function policyCode(req) {
  const parsed = code.safeParse(req.params.code);
  if (!parsed.success) {
    throw Object.assign(new Error('Mã chính sách không hợp lệ'), { status: 400, appCode: 'POLICY_CODE_INVALID' });
  }
  return parsed.data;
}

const listPublished = async (_req, res) => res.json({ success: true, data: await service.listPublished() });
const getPublished = async (req, res) => res.json({ success: true, data: await service.getPublished(policyCode(req)) });
const listPolicies = async (_req, res) => res.json({ success: true, data: await service.listPolicies() });
const getPolicy = async (req, res) => res.json({ success: true, data: await service.getPolicy(policyCode(req)) });
const createPolicy = async (req, res) => res.status(201).json({ success: true, data: await service.createPolicy(req.body) });
const saveDraft = async (req, res) => res.json({
  success: true, data: await service.saveDraft(policyCode(req), req.body.draftContent),
});
const publishPolicy = async (req, res) => res.json({ success: true, data: await service.publishPolicy(policyCode(req)) });
const withdrawPolicy = async (req, res) => res.json({ success: true, data: await service.withdrawPolicy(policyCode(req)) });

module.exports = { listPublished, getPublished, listPolicies, getPolicy, createPolicy, saveDraft, publishPolicy, withdrawPolicy };
