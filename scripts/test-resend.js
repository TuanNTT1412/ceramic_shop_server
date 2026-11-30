const path = require('node:path');
const dotenv = require('dotenv');
const { sendEmail } = require('../src/modules/email/email.service');

async function main() {
  const [recipient, ...extraArgs] = process.argv.slice(2);
  const to = recipient?.trim();
  if (extraArgs.length || !to || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(to)) {
    throw new Error('Cách dùng: node scripts/test-resend.js <email-nguoi-nhan>');
  }

  dotenv.config({ path: path.join(__dirname, '../.env'), quiet: true });
  const { id } = await sendEmail({
    to,
    subject: 'Kiểm tra Resend - Gốm Sứ Hữu Nhật',
    text: 'Đây là email kiểm tra tích hợp Resend của Gốm Sứ Hữu Nhật.',
  });
  console.log(`Resend đã nhận yêu cầu gửi. Email ID: ${id}`);
}

main().catch((error) => {
  console.error(`Gửi thử thất bại. ${error.message}`);
  process.exitCode = 1;
});
