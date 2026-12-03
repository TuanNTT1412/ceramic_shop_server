const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const prisma = require('../src/config/db');
const { publish } = require('../src/modules/policy/policy.service');
const { markdown } = require('../src/modules/policy/policy.validation');

const entries = [
  ['SHIPPING', 'Chính sách giao hàng và vận chuyển', true, true],
  ['PAYMENT', 'Chính sách thanh toán', true, true],
  ['RETURN_REFUND', 'Chính sách đổi trả và hoàn tiền', false, true],
  ['ORDER_CANCELLATION', 'Chính sách đặt hàng và hủy đơn', true, false],
];

function loadMarkdown(file) {
  return markdown.parse(readFileSync(join(__dirname, 'policies', file), 'utf8'));
}

async function seedPolicies(db) {
  const policies = entries.map(([code, title, hasContent, hasDraft]) => ({
    code,
    title,
    content: hasContent ? loadMarkdown(code + '.md') : null,
    draftContent: hasDraft ? loadMarkdown(code + '.draft.md') : null,
  }));

  return db.$transaction(async tx => {
    const results = [];
    for (const { code, title, content, draftContent } of policies) {
      const id = randomUUID();
      const { count } = await tx.storePolicy.createMany({ data: { id, code, title, draftContent }, skipDuplicates: true });
      if (!count) {
        results.push({ code, outcome: 'existing' });
        continue;
      }
      const policy = await tx.storePolicy.findUniqueOrThrow({ where: { id } });
      if (content !== null) await publish(tx, policy, content, draftContent);
      results.push({ code, outcome: content === null ? 'draft' : 'published' });
    }
    return results;
  }, { timeout: 30000 });
}

if (require.main === module) {
  seedPolicies(prisma).then(results => console.log(JSON.stringify(results, null, 2))).catch(error => {
    console.error('Store policy seed failed:', error.code || error.name);
    process.exitCode = 1;
  }).finally(() => prisma.$disconnect());
}

module.exports = { seedPolicies };
