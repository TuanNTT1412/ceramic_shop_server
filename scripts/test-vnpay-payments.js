const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHmac, randomUUID } = require('node:crypto');
const { test } = require('node:test');

const database = new URL(process.env.DATABASE_URL || 'postgresql://invalid/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) || !database.pathname.endsWith('_test')) {
  throw new Error('Set DATABASE_URL to a dedicated local PostgreSQL database named *_test.');
}

const secret = 'fixture-secret-never-used-with-vnpay';
const merchant = 'TESTVN01';
Object.assign(process.env, {
  VNPAY_HASH_SECRET: secret, VNPAY_TMN_CODE: merchant,
  VNPAY_PAYMENT_URL: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
  VNPAY_RETURN_URL: 'http://localhost:5000/api/v1/payments/vnpay/return',
  JWT_ACCESS_SECRET: 'fixture-payment-jwt',
});

const prisma = require('../src/config/db');
const express = require('express');
const jwt = require('jsonwebtoken');
const routes = require('../src/routes');
const errorHandler = require('../src/middlewares/error.middleware');
const sign = input => createHmac('sha512', secret).update(input).digest('hex');
const vnpDate = date => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium',
}).format(date).replace(/\D/g, '');

function signedCallback(fields) {
  const query = new URLSearchParams(Object.entries(fields).sort(([a], [b]) => a < b ? -1 : 1));
  query.set('vnp_SecureHash', sign(query.toString()));
  return query;
}

test('VNPay checkout, signed callbacks, payment exceptions and Order guards', async t => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', routes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const localFetch = global.fetch;

  const suffix = randomUUID();
  const owner = randomUUID();
  const stranger = randomUUID();
  const admin = randomUUID();
  const userIds = [owner, stranger, admin];
  const productId = randomUUID();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    try {
      await prisma.paymentTransaction.deleteMany({ where: { order: { customerId: owner } } });
      await prisma.order.deleteMany({ where: { customerId: owner } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.product.deleteMany({ where: { id: productId } });
      await prisma.category.deleteMany({ where: { name: suffix } });
    } finally {
      await prisma.$disconnect();
    }
  });

  for (const [id, role] of [[owner, 'CUSTOMER'], [stranger, 'CUSTOMER'], [admin, 'ADMIN']]) {
    await prisma.user.create({
      data: { id, email: `${id}@example.test`, password: 'fixture', name: 'Fixture', role, emailVerified: true },
    });
  }

  async function request(path, { body, actor, method = body ? 'POST' : 'GET' } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (actor) {
      const role = actor === admin ? 'ADMIN' : 'CUSTOMER';
      headers.Authorization = `Bearer ${jwt.sign({ userId: actor, role }, process.env.JWT_ACCESS_SECRET, { expiresIn: '1h' })}`;
    }
    const response = await localFetch(base + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    });
    return { http: response.status, ...await response.json() };
  }

  const payment = '/payments/vnpay';
  const start = (orderId, actor = owner) => request(payment + '/checkout', { body: { orderId }, actor });
  const ipn = query => request(payment + '/ipn?' + query);
  const makeOrder = async (offset = 0) => {
    const createdAt = new Date(Date.now() + offset);
    return prisma.order.create({ data: {
      customerId: owner, orderCode: randomUUID(), receiverName: 'Fixture', receiverPhone: '000',
      deliveryType: 'PICKUP', paymentMethod: 'VNPAY', totalAmount: 150000,
      createdAt, paymentExpiresAt: new Date(createdAt.getTime() + 30 * 60_000),
    } });
  };

  function successFields(reference, transactionNo, paidAt = new Date()) {
    return {
      vnp_TmnCode: merchant, vnp_TxnRef: reference, vnp_Amount: '15000000',
      vnp_ResponseCode: '00', vnp_TransactionStatus: '00', vnp_TransactionNo: transactionNo,
      vnp_BankCode: 'NCB', vnp_PayDate: vnpDate(paidAt),
    };
  }

  const category = await prisma.category.create({ data: { name: suffix } });
  // Select only the fields involved in this fixture; the unrelated Product drift stays untouched.
  await prisma.$executeRaw`INSERT INTO "Product" ("id", "categoryId", "name", "description", "updatedAt")
    VALUES (${productId}, ${category.id}, 'Fixture', 'Fixture', CURRENT_TIMESTAMP)`;
  const variant = await prisma.productVariant.create({
    data: { productId, variantName: 'Fixture', price: 150000, stockQuantity: 10 },
  });
  const cart = await prisma.cart.create({ data: { userId: owner } });
  const fillCart = () => prisma.cartItem.create({ data: { cartId: cart.id, variantId: variant.id, quantity: 1 } });
  const checkoutBody = { receiverName: 'Fixture', receiverPhone: '0911111111', deliveryType: 'PICKUP' };
  await fillCart();
  assert.equal((await request('/orders', { actor: owner, body: { ...checkoutBody, paymentMethod: 'PAYOS' } })).http, 400);
  const created = await request('/orders', { actor: owner, body: { ...checkoutBody, paymentMethod: 'VNPAY' } });
  assert.equal(created.http, 201);
  const order = created.data.order;
  assert.equal(order.paymentStatus, 'UNPAID');
  assert.equal(Date.parse(order.paymentExpiresAt) - Date.parse(order.createdAt), 30 * 60_000);
  assert.equal((await request(payment + '/checkout', { body: { orderId: order.id } })).http, 401);
  assert.equal((await start(order.id, stranger)).http, 404);
  const pendingCheckout = await Promise.all([start(order.id), start(order.id)]);
  assert.deepEqual(pendingCheckout.map(result => result.http).sort(), [200, 201]);
  assert.equal(pendingCheckout[0].data.reference, pendingCheckout[1].data.reference);
  const attempt = pendingCheckout.find(result => result.http === 201).data;
  const signedUrl = new URL(attempt.checkoutUrl);
  const signature = signedUrl.searchParams.get('vnp_SecureHash');
  assert.equal(signedUrl.searchParams.get('vnp_Amount'), '15000000');
  assert.equal(signedUrl.searchParams.get('vnp_ExpireDate'), vnpDate(new Date(order.paymentExpiresAt)));
  assert.equal(signedUrl.searchParams.get('vnp_TxnRef'), attempt.reference);
  assert.equal(signature === sign(signedUrl.search.slice(1).split('&vnp_SecureHash=')[0]), true);
  assert.equal((await localFetch(base + payment + '/reconcile', { method: 'POST' })).status, 404);
  assert.equal((await request(`/orders/admin/${order.id}/payment`, {
    method: 'PATCH', actor: admin, body: { paymentStatus: 'PAID' },
  })).http, 409);
  assert.equal((await request(`/orders/admin/${order.id}/status`, {
    method: 'PATCH', actor: admin, body: { orderStatus: 'COMPLETED' },
  })).http, 409);

  const paid = successFields(attempt.reference, '12345001');
  const correct = signedCallback(paid);
  const tampered = new URLSearchParams(correct);
  tampered.set('vnp_Amount', '100');
  assert.equal((await ipn(tampered)).RspCode, '97');
  assert.equal((await ipn(signedCallback({ ...paid, vnp_TmnCode: 'OTHER001' }))).RspCode, '97');
  assert.equal((await ipn(signedCallback({ ...paid, vnp_Amount: '100' }))).RspCode, '04');
  assert.equal((await ipn(signedCallback({ ...paid, vnp_TxnRef: randomUUID().replaceAll('-', '') }))).RspCode, '01');
  assert.equal((await ipn(correct + '&vnp_TxnRef=duplicate')).RspCode, '97');
  const browserResult = await request(payment + '/return?' + correct);
  assert.equal(browserResult.data.paymentStatus, 'UNPAID');
  assert.equal(browserResult.data.transactionStatus, 'PENDING_CONFIRMATION');
  assert.equal(Object.hasOwn(browserResult.data, 'orderId'), false);
  assert.equal((await request(payment + '/return?' + tampered)).http, 400);
  const resolve = (reference, actor) => request(payment + '/return/resolve', { body: { reference }, actor });
  assert.equal((await resolve(attempt.reference)).http, 401);
  assert.equal((await resolve(attempt.reference, stranger)).http, 404);
  assert.equal((await resolve(attempt.reference, admin)).http, 404);
  assert.equal((await resolve('0'.repeat(32), owner)).http, 404);
  const resolved = await resolve(browserResult.data.reference, owner);
  assert.equal(resolved.data.orderId, order.id);
  assert.equal(resolved.data.paymentExpiresAt, order.paymentExpiresAt);
  assert.equal(resolved.data.paymentStatus, 'UNPAID');
  assert.deepEqual((await Promise.all([ipn(correct), ipn(correct)])).map(reply => reply.RspCode).sort(), ['00', '02']);
  const settled = await prisma.order.findUnique({ where: { id: order.id } });
  assert.equal(settled.paymentStatus, 'PAID');
  assert.ok(settled.paidAt);
  assert.equal((await request(payment + '/return?' + correct)).data.paymentStatus, 'PAID');
  assert.equal((await request(`/orders/admin/${order.id}/status`, {
    method: 'PATCH', actor: admin, body: { orderStatus: 'CANCELED', cancelReason: 'Fixture' },
  })).http, 409);
  assert.equal((await start(order.id)).http, 409);

  const retryOrder = await makeOrder();
  const first = (await start(retryOrder.id)).data;
  const refused = { ...successFields(first.reference, '0'), vnp_ResponseCode: '24', vnp_TransactionStatus: '02' };
  assert.equal((await ipn(signedCallback(refused))).RspCode, '00');
  assert.equal((await prisma.paymentTransaction.findUnique({ where: { reference: first.reference } })).status, 'CANCELED');
  const failedReturn = await request(payment + '/return?' + signedCallback(refused));
  const retry = await resolve(failedReturn.data.reference, owner);
  assert.equal(retry.data.transactionStatus, 'CANCELED');
  assert.equal(retry.data.orderStatus, 'PENDING');
  const second = (await start(retry.data.orderId)).data;
  assert.notEqual(first.reference, second.reference);
  assert.equal(first.expiresAt, second.expiresAt);
  assert.equal((await start((await makeOrder(-31 * 60_000)).id)).code, 'PAYMENT_EXPIRED');

  assert.equal((await start(retryOrder.id)).data.reference, second.reference);
  assert.equal((await ipn(signedCallback(successFields(second.reference, '12345002')))).RspCode, '00');
  const afterIpn = await prisma.order.findUnique({ where: { id: retryOrder.id } });
  assert.equal(afterIpn.paymentStatus, 'PAID');
  assert.equal((await ipn(signedCallback(successFields(first.reference, '12345003')))).RspCode, '00');
  const duplicatePayment = await request(payment + '/return?' + signedCallback(successFields(first.reference, '12345003')));
  assert.equal(duplicatePayment.data.requiresReview, true);
  assert.equal((await prisma.order.findUnique({ where: { id: retryOrder.id } })).paidAt.getTime(), afterIpn.paidAt.getTime());

  const lateOrder = await makeOrder();
  const late = (await start(lateOrder.id)).data;
  const lateFields = successFields(late.reference, '12345004', new Date(lateOrder.paymentExpiresAt.getTime() + 2000));
  assert.equal((await ipn(signedCallback(lateFields))).RspCode, '00');
  const lateDetails = await request(payment + '/return?' + signedCallback(lateFields));
  assert.equal(lateDetails.data.transactionStatus, 'SUCCEEDED');
  assert.equal(lateDetails.data.paymentStatus, 'UNPAID');
  assert.equal(lateDetails.data.requiresReview, true);
  assert.equal((await start(lateOrder.id)).http, 409);

  await fillCart();
  const cod = await request('/orders', { actor: owner, body: { ...checkoutBody, paymentMethod: 'COD' } });
  assert.equal(cod.http, 201);
  assert.equal(cod.data.order.paymentStatus, 'UNPAID');
  assert.equal(cod.data.order.paymentExpiresAt, null);
  assert.equal((await start(cod.data.order.id)).http, 409);
  assert.equal((await request(`/orders/${cod.data.order.id}/cancel`, { method: 'PATCH', actor: owner })).http, 200);
});
