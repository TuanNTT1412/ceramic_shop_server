const { createHash, randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const prisma = require('../../config/db');
const { sendEmail } = require('../email/email.service');
const { authError } = require('./auth.errors');

const VERIFY_EMAIL = 'VERIFY_EMAIL';
const RESET_PASSWORD = 'RESET_PASSWORD';
const CHANGE_PASSWORD = 'CHANGE_PASSWORD';
const COOLDOWN_MS = 2 * 60 * 1000;
const actions = {
  [VERIFY_EMAIL]: { minutes: 60, path: '/verify-email', title: 'Xác thực địa chỉ email' },
  [RESET_PASSWORD]: { minutes: 30, path: '/reset-password', title: 'Đặt lại mật khẩu' },
  [CHANGE_PASSWORD]: { minutes: 30, path: '/confirm-password-change', title: 'Xác nhận đổi mật khẩu' },
};

const digest = (token) => createHash('sha256').update(token).digest('hex');
const validAccount = (user, purpose) =>
  user?.isActive && (purpose === VERIFY_EMAIL ? !user.emailVerified : user.emailVerified || purpose === RESET_PASSWORD);

async function lockUser(tx, userId) {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  return tx.user.findUnique({ where: { id: userId } });
}

async function issueAction(user, purpose) {
  const { path, minutes, title } = actions[purpose];
  const origin = new URL(process.env.FRONTEND_URL);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) {
    throw new Error('Invalid frontend URL configuration');
  }
  const link = new URL(path, origin);
  const token = randomBytes(32).toString('hex');
  const tokenHash = digest(token);
  link.hash = new URLSearchParams({ token }).toString();

  const issued = await prisma.$transaction(async (tx) => {
    const current = await lockUser(tx, user.id);
    if (!validAccount(current, purpose) || current.sessionVersion !== user.sessionVersion || current.email !== user.email) {
      return false;
    }
    const key = { userId: user.id, purpose };
    const previous = await tx.accountActionToken.findUnique({ where: { userId_purpose: key } });
    const now = Date.now();
    if (previous && now - previous.createdAt.getTime() < COOLDOWN_MS) return false;
    const dates = { createdAt: new Date(now), expiresAt: new Date(now + minutes * 60_000) };
    await tx.accountActionToken.upsert({
      where: { userId_purpose: key },
      create: { ...key, tokenHash, ...dates },
      update: { tokenHash, ...dates },
    });
    return true;
  });
  if (!issued) return false;

  await sendEmail({
    to: user.email,
    subject: `${title} | Gốm Sứ Hữu Nhật`,
    text: `Gốm Sứ Hữu Nhật\n\n${title} tại: ${link}\n\nLiên kết chỉ dùng một lần và hết hạn sau ${minutes} phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.`,
  });
  return true;
}

async function requestPublicAction(email, purpose) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!validAccount(user, purpose)) return;
  try {
    await issueAction(user, purpose);
  } catch {
    // Keep the public response identical for all email addresses.
    console.warn('Account email could not be sent', purpose);
  }
}

async function requestPasswordChange(userId, currentPassword) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!validAccount(user, CHANGE_PASSWORD)) {
    throw authError(403, 'ACCOUNT_UNAVAILABLE', 'Tài khoản không thể đổi mật khẩu.');
  }
  if (!(await bcrypt.compare(currentPassword, user.password))) {
    throw authError(400, 'WRONG_PASSWORD', 'Mật khẩu hiện tại không chính xác.');
  }
  let issued;
  try {
    issued = await issueAction(user, CHANGE_PASSWORD);
  } catch {
    throw authError(503, 'EMAIL_SEND_FAILED', 'Chưa gửi được email xác nhận. Hãy thử lại sau.');
  }
  if (!issued) {
    throw authError(429, 'EMAIL_COOLDOWN', 'Hãy chờ ít nhất 2 phút trước khi yêu cầu lại.');
  }
}

const invalid = () => authError(400, 'INVALID_LINK', 'Liên kết không hợp lệ hoặc đã được sử dụng.');
const expired = () => authError(410, 'EXPIRED_LINK', 'Liên kết đã hết hạn. Vui lòng yêu cầu một liên kết mới.');

async function findPendingAction(where) {
  const pending = await prisma.accountActionToken.findFirst({ where, include: { user: true } });
  if (!pending || !validAccount(pending.user, where.purpose)) throw invalid();
  if (pending.expiresAt <= new Date()) throw expired();
  return pending;
}

async function checkAction(token, purpose) {
  await findPendingAction({ tokenHash: digest(token), purpose });
}

async function consumeAction(token, purpose, password) {
  const where = { tokenHash: digest(token), purpose };
  const pending = await findPendingAction(where);

  // Clicking a link alone must not activate a password chosen by someone else.
  const matchesPassword = await bcrypt.compare(password, pending.user.password);
  if (purpose === VERIFY_EMAIL && !matchesPassword) {
    throw authError(400, 'WRONG_PASSWORD', 'Mật khẩu đăng ký không chính xác.');
  }
  if (purpose !== VERIFY_EMAIL && matchesPassword) {
    throw authError(400, 'SAME_PASSWORD', 'Mật khẩu mới phải khác mật khẩu hiện tại.');
  }
  const hash = purpose === VERIFY_EMAIL ? null : await bcrypt.hash(password, 10);

  await prisma.$transaction(async (tx) => {
    const user = await lockUser(tx, pending.userId);
    if (!validAccount(user, purpose) || user.sessionVersion !== pending.user.sessionVersion) throw invalid();
    const fresh = await tx.accountActionToken.findFirst({ where });
    if (!fresh) throw invalid();
    if (fresh.expiresAt <= new Date()) throw expired();
    await tx.accountActionToken.delete({ where: { tokenHash: fresh.tokenHash } });
    if (purpose === VERIFY_EMAIL) {
      await tx.user.update({ where: { id: user.id }, data: { emailVerified: true } });
      return;
    }
    await tx.user.update({
      where: { id: user.id },
      data: { password: hash, sessionVersion: { increment: 1 } },
    });
    await tx.refreshToken.deleteMany({ where: { userId: user.id } });
    await tx.accountActionToken.deleteMany({ where: { userId: user.id } });
  });
}

module.exports = {
  VERIFY_EMAIL, RESET_PASSWORD, CHANGE_PASSWORD,
  lockUser, issueAction, requestPublicAction, requestPasswordChange, checkAction, consumeAction,
};
