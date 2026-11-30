const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../../config/db');
const { authError } = require('./auth.errors');
const { issueAction, lockUser, VERIFY_EMAIL } = require('./account-action.service');

const invalidCredentials = () => authError(401, 'INVALID_CREDENTIALS', 'Email hoặc mật khẩu không đúng.');
const invalidRefresh = () => authError(401, 'INVALID_REFRESH', 'Refresh token không hợp lệ hoặc đã hết hạn.');
const duplicateEmail = () => authError(409, 'EMAIL_IN_USE', 'Email đã được sử dụng.');
const publicUser = ({ id, name, email, role }) => ({ id, name, email, role });

function checkAccount(user) {
  if (!user.isActive) {
    throw authError(403, 'ACCOUNT_LOCKED', 'Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.');
  }
  if (!user.emailVerified) {
    throw authError(403, 'EMAIL_NOT_VERIFIED', 'Vui lòng xác thực địa chỉ email trước khi đăng nhập.');
  }
}

async function createSession(tx, user) {
  const session = { userId: user.id, version: user.sessionVersion };
  const accessToken = jwt.sign({ ...session, role: user.role }, process.env.JWT_ACCESS_SECRET, {
    expiresIn: process.env.JWT_ACCESS_EXPIRES,
  });
  const refreshToken = jwt.sign(session, process.env.JWT_REFRESH_SECRET, {
    expiresIn: process.env.JWT_REFRESH_EXPIRES,
    jwtid: randomUUID(),
  });
  await tx.refreshToken.create({
    data: {
      token: refreshToken,
      userId: user.id,
      expiresAt: new Date(jwt.decode(refreshToken).exp * 1000),
    },
  });
  return { accessToken, refreshToken };
}

async function register({ name, email, password }) {
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) throw duplicateEmail();
  const hashed = await bcrypt.hash(password, 10);
  let user;
  try {
    user = await prisma.user.create({ data: { name, email, password: hashed } });
  } catch (error) {
    if (error.code === 'P2002') throw duplicateEmail();
    throw error;
  }

  let emailSent = false;
  try {
    emailSent = await issueAction(user, VERIFY_EMAIL);
  } catch {
    console.warn('Registration email could not be sent');
  }
  return { ...publicUser(user), emailSent };
}

async function login({ email, password }) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !(await bcrypt.compare(password, user.password))) throw invalidCredentials();
  return prisma.$transaction(async (tx) => {
    const current = await lockUser(tx, user.id);
    if (!current || current.sessionVersion !== user.sessionVersion) throw invalidCredentials();
    checkAccount(current);
    const tokens = await createSession(tx, current);
    return { user: publicUser(current), ...tokens };
  });
}

async function refresh(token) {
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_REFRESH_SECRET);
  } catch {
    throw invalidRefresh();
  }
  if (typeof payload?.userId !== 'string') throw invalidRefresh();
  return prisma.$transaction(async (tx) => {
    const user = await lockUser(tx, payload.userId);
    if (!user || (payload.version ?? 0) !== user.sessionVersion) throw invalidRefresh();
    checkAccount(user);
    const consumed = await tx.refreshToken.deleteMany({
      where: { token, userId: user.id, expiresAt: { gt: new Date() } },
    });
    if (!consumed.count) throw invalidRefresh();
    return createSession(tx, user);
  });
}

async function logout(token) {
  if (typeof token === 'string' && token) await prisma.refreshToken.deleteMany({ where: { token } });
}

module.exports = { register, login, refresh, logout };
