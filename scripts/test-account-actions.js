const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');

// Require an explicitly selected local database before importing Prisma.
const database = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) || !database.pathname.endsWith('_test')) {
  throw new Error('Set DATABASE_URL to a dedicated local PostgreSQL database named *_test.');
}
Object.assign(process.env, {
  JWT_ACCESS_SECRET: 'local-test-access',
  JWT_REFRESH_SECRET: 'local-test-refresh',
  JWT_ACCESS_EXPIRES: '15m',
  JWT_REFRESH_EXPIRES: '7d',
  FRONTEND_URL: 'http://localhost:5173',
  RESEND_API_KEY: 'fake-test-key',
  EMAIL_FROM: 'Example <sender@example.test>',
});

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const authRoutes = require('../src/modules/auth/auth.route');
const userRoutes = require('../src/modules/user/user.route');
const errorHandler = require('../src/middlewares/error.middleware');

test('email confirmation, recovery, password change and session lifecycle', async (t) => {
  const app = express();
  app.use(express.json());
  app.use('/auth', authRoutes);
  app.use('/users', userRoutes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const realFetch = global.fetch;
  const outbox = [];
  let failDelivery = false;
  global.fetch = async (url, options) => {
    if (url !== 'https://api.resend.com/emails') throw new Error('Unexpected outbound request');
    assert.equal(options.headers.Authorization === 'Bearer fake-test-key', true);
    outbox.push(JSON.parse(options.body));
    return failDelivery
      ? Response.json({ name: 'validation_error' }, { status: 403 })
      : Response.json({ id: randomUUID() });
  };

  const suffix = randomUUID();
  const email = `account-${suffix}@example.test`;
  const admin = `admin-${suffix}@example.test`;
  const staff = `staff-${suffix}@example.test`;
  const password = 'original-test-password';
  t.after(async () => {
    global.fetch = realFetch;
    await new Promise(resolve => server.close(resolve));
    try {
      await prisma.user.deleteMany({ where: { email: { in: [email, admin, staff] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  async function call(route, body, status, { method = 'POST', bearer } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const response = await realFetch(origin + route, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${route}`);
    return result;
  }

  async function readLink(index, path) {
    for (let attempt = 0; attempt < 100 && !outbox[index]; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(outbox[index]?.to, email);
    const url = new URL(outbox[index].text.match(/https?:\/\/\S+/)[0]);
    assert.equal(url.origin, process.env.FRONTEND_URL);
    assert.equal(url.pathname, path);
    assert.equal(url.search, '');
    return new URLSearchParams(url.hash.slice(1)).get('token');
  }

  async function checkPasswordLink(path, purpose, token, wrongPurposeToken) {
    const route = `/auth/${path}/check`;
    const where = { userId_purpose: { userId, purpose } };
    const original = await prisma.accountActionToken.findUnique({ where });
    await call(route, { token }, 200);
    await call(route, { token }, 200);
    await call(route, { token: 'malformed' }, 400);
    assert.equal((await call(route, { token: '0'.repeat(64) }, 400)).code, 'INVALID_LINK');
    assert.equal((await call(route, { token: wrongPurposeToken }, 400)).code, 'INVALID_LINK');
    assert.deepEqual(await prisma.accountActionToken.findUnique({ where }), original);
    await prisma.accountActionToken.update({ where, data: { expiresAt: new Date(0) } });
    assert.equal((await call(route, { token }, 410)).code, 'EXPIRED_LINK');
    assert.equal((await call(`/auth/${path}`, { token, password: 'expired-test-password' }, 410)).code, 'EXPIRED_LINK');
    await prisma.accountActionToken.update({ where, data: { expiresAt: original.expiresAt } });
  }

  failDelivery = true;
  const registration = await call('/auth/register', { name: 'Test Customer', email, password }, 201);
  failDelivery = false;
  const { id: userId, emailSent } = registration.data;
  assert.equal(emailSent, false);
  assert.equal((await call('/auth/login', { email, password }, 403)).code, 'EMAIL_NOT_VERIFIED');
  assert.equal((await call('/auth/login', { email, password: 'wrong' }, 401)).code, 'INVALID_CREDENTIALS');
  assert.equal(await prisma.refreshToken.count({ where: { userId } }), 0);

  const initial = await readLink(0, '/verify-email');
  await prisma.accountActionToken.updateMany({
    where: { userId },
    data: { createdAt: new Date(0), expiresAt: new Date(0) },
  });
  assert.equal((await call('/auth/verify-email/check', { token: initial }, 410)).code, 'EXPIRED_LINK');
  assert.equal((await call('/auth/verify-email', { token: initial, password }, 410)).code, 'EXPIRED_LINK');
  const request = await call('/auth/resend-verification', { email }, 202);
  const activation = await readLink(1, '/verify-email');
  assert.notEqual(activation, initial);
  assert.equal(await prisma.accountActionToken.count({ where: { tokenHash: activation } }), 0);
  await call('/auth/verify-email/check', { token: activation }, 200);
  await call('/auth/verify-email/check', { token: activation }, 200);
  assert.equal((await prisma.user.findUnique({ where: { id: userId } })).emailVerified, false);
  assert.equal((await call('/auth/verify-email/check', { token: '0'.repeat(64) }, 400)).code, 'INVALID_LINK');
  assert.deepEqual(await call('/auth/resend-verification', { email: 'missing@example.test' }, 202), request);
  await call('/auth/resend-verification', { email }, 202);
  await call('/auth/reset-password', { token: activation, password: 'new-test-password' }, 400);
  await call('/auth/verify-email', { token: activation, password: 'wrong' }, 400);
  await call('/auth/verify-email', { token: activation, password }, 200);
  assert.equal((await call('/auth/verify-email/check', { token: activation }, 400)).code, 'INVALID_LINK');
  await call('/auth/verify-email', { token: activation, password }, 400);
  assert.equal(outbox.length, 2);

  const session = (await call('/auth/login', { email, password }, 200)).data;
  await call('/users/profile', undefined, 200, { method: 'GET', bearer: session.accessToken });
  await call('/users/admin', undefined, 403, { method: 'GET', bearer: session.accessToken });
  const rotated = (await call('/auth/refresh', { refreshToken: session.refreshToken }, 200)).data;
  assert.notEqual(rotated.refreshToken, session.refreshToken);
  await call('/auth/refresh', { refreshToken: session.refreshToken }, 401);

  await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
  assert.equal((await call('/auth/login', { email, password }, 403)).code, 'ACCOUNT_LOCKED');
  await call('/auth/refresh', { refreshToken: rotated.refreshToken }, 403);
  await call('/users/profile', undefined, 401, { method: 'GET', bearer: rotated.accessToken });
  await prisma.user.update({ where: { id: userId }, data: { isActive: true } });

  const recovery = await call('/auth/forgot-password', { email }, 202);
  assert.deepEqual(await call('/auth/forgot-password', { email: 'missing@example.test' }, 202), recovery);
  const reset = await readLink(2, '/reset-password');
  assert.equal((await call('/auth/verify-email/check', { token: reset }, 400)).code, 'INVALID_LINK');
  await checkPasswordLink('reset-password', 'RESET_PASSWORD', reset, activation);
  assert.equal((await call('/auth/confirm-password-change/check', { token: reset }, 400)).code, 'INVALID_LINK');
  const resetPassword = 'reset-test-password';
  await call('/auth/reset-password', { token: reset, password: resetPassword }, 200);
  assert.equal((await call('/auth/reset-password/check', { token: reset }, 400)).code, 'INVALID_LINK');
  await call('/auth/reset-password', { token: reset, password: 'another-test-password' }, 400);
  await call('/auth/refresh', { refreshToken: rotated.refreshToken }, 401);
  await call('/users/profile', undefined, 401, { method: 'GET', bearer: rotated.accessToken });
  await call('/auth/login', { email, password }, 401);

  const active = (await call('/auth/login', { email, password: resetPassword }, 200)).data;
  const changeOptions = { method: 'PUT', bearer: active.accessToken };
  await call('/users/change-password', { currentPassword: 'wrong' }, 400, changeOptions);
  failDelivery = true;
  assert.equal((await call('/users/change-password', { currentPassword: resetPassword }, 503, changeOptions)).code, 'EMAIL_SEND_FAILED');
  failDelivery = false;
  await prisma.accountActionToken.updateMany({
    where: { userId, purpose: 'CHANGE_PASSWORD' },
    data: { createdAt: new Date(0) },
  });
  await call('/users/change-password', { currentPassword: resetPassword }, 202, changeOptions);
  await call('/users/change-password', { currentPassword: resetPassword }, 429, changeOptions);
  const change = await readLink(4, '/confirm-password-change');
  await checkPasswordLink('confirm-password-change', 'CHANGE_PASSWORD', change, reset);
  assert.equal((await call('/auth/reset-password/check', { token: change }, 400)).code, 'INVALID_LINK');
  await call('/users/profile', undefined, 200, { method: 'GET', bearer: active.accessToken });
  const finalPassword = 'changed-test-password';
  const concurrent = await Promise.all([
    realFetch(origin + '/auth/confirm-password-change', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: change, password: finalPassword }),
    }),
    realFetch(origin + '/auth/confirm-password-change', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: change, password: finalPassword }),
    }),
  ]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 400]);
  assert.equal((await call('/auth/confirm-password-change/check', { token: change }, 400)).code, 'INVALID_LINK');
  await call('/auth/refresh', { refreshToken: active.refreshToken }, 401);
  await call('/users/profile', undefined, 401, { method: 'GET', bearer: active.accessToken });
  const final = (await call('/auth/login', { email, password: finalPassword }, 200)).data;
  await call('/auth/logout', { refreshToken: final.refreshToken }, 200);
  await call('/auth/refresh', { refreshToken: final.refreshToken }, 401);

  const hash = await bcrypt.hash(password, 10);
  for (const [address, role, status] of [[admin, 'ADMIN', 200], [staff, 'STAFF', 403]]) {
    const legacy = await prisma.user.create({ data: { name: 'Test Role', email: address, role, password: hash, emailVerified: true } });
    const roleSession = (await call('/auth/login', { email: address, password }, 200)).data;
    assert.equal(roleSession.user.role, role);
    await call('/users/admin', undefined, status, { method: 'GET', bearer: roleSession.accessToken });
    const oldAccess = jwt.sign({ userId: legacy.id, role }, process.env.JWT_ACCESS_SECRET, { expiresIn: '15m' });
    const oldRefresh = jwt.sign({ userId: legacy.id }, process.env.JWT_REFRESH_SECRET, { expiresIn: '1h' });
    await prisma.refreshToken.create({
      data: { userId: legacy.id, token: oldRefresh, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    await call('/users/admin', undefined, status, { method: 'GET', bearer: oldAccess });
    await call('/auth/refresh', { refreshToken: oldRefresh }, 200);
  }
});
