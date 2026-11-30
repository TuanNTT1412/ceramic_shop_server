const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');

const database = new URL(process.env.DATABASE_URL || 'postgresql://invalid/');
if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) || !database.pathname.endsWith('_test')) {
  throw new Error('Set DATABASE_URL to a dedicated local PostgreSQL database named *_test.');
}

const secret = 'local-expiry-fixture-only';
Object.assign(process.env, {
  VNPAY_TMN_CODE: 'TESTVN01', VNPAY_HASH_SECRET: secret,
  VNPAY_PAYMENT_URL: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
  VNPAY_RETURN_URL: 'http://localhost:5000/api/v1/payments/vnpay/return',
  JWT_ACCESS_SECRET: 'local-expiry-jwt', VNPAY_EXPIRY_WORKER_ENABLED: 'true',
});

const express = require('express');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const routes = require('../src/routes');
const errorHandler = require('../src/middlewares/error.middleware');
const { processExpiredOrders } = require('../src/modules/order/order-expiration.service');
const { startVnpayExpiryWorker } = require('../src/modules/order/order-expiration.worker');

const vnpDate = date => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium',
}).format(date).replace(/\D/g, '');

test('VNPay deadline cancellation, late IPN and concurrent Order inventory', async t => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', routes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const httpFetch = global.fetch;
  let outboundCalls = 0;
  global.fetch = async () => {
    outboundCalls++;
    throw new Error('Unexpected outbound request in expiry test');
  };
  const actors = Object.fromEntries(['CUSTOMER', 'OTHER', 'ADMIN', 'STAFF'].map(role => [role, randomUUID()]));
  const categoryName = randomUUID();
  const productId = randomUUID();
  let stopWorker = () => {};
  t.after(async () => {
    stopWorker();
    global.fetch = httpFetch;
    await new Promise(resolve => server.close(resolve));
    try {
      const customerId = { in: Object.values(actors) };
      await prisma.paymentTransaction.deleteMany({ where: { order: { customerId } } });
      await prisma.order.deleteMany({ where: { customerId } });
      await prisma.user.deleteMany({ where: { id: { in: Object.values(actors) } } });
      await prisma.product.deleteMany({ where: { id: productId } });
      await prisma.category.deleteMany({ where: { name: categoryName } });
    } finally {
      await prisma.$disconnect();
    }
  });
  for (const [role, id] of Object.entries(actors)) {
    await prisma.user.create({ data: {
      id, email: `${id}@example.test`, name: 'Fixture', password: 'fixture',
      role: role === 'OTHER' ? 'CUSTOMER' : role, emailVerified: true,
    } });
  }

  async function request(path, method, actor = 'CUSTOMER', body) {
    const token = jwt.sign({ userId: actors[actor], role: actor === 'OTHER' ? 'CUSTOMER' : actor },
      process.env.JWT_ACCESS_SECRET, { expiresIn: '1h' });
    const res = await httpFetch(base + path, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { http: res.status, ...await res.json() };
  }
  const cancel = (id, actor) => request(`/orders/${id}/cancel`, 'PATCH', actor);
  const adminStatus = (id, status, actor = 'ADMIN') => request(`/orders/admin/${id}/status`, 'PATCH', actor,
    { orderStatus: status, cancelReason: 'Fixture', shippingProvider: 'GHTK', trackingCode: 'fixture' });
  const payment = (id, actor) => request(`/payments/vnpay/orders/${id}`, 'GET', actor);
  const category = await prisma.category.create({ data: { name: categoryName } });
  await prisma.$executeRaw`INSERT INTO "Product" ("id", "categoryId", "name", "description", "updatedAt")
    VALUES (${productId}, ${category.id}, 'Fixture', 'Fixture', CURRENT_TIMESTAMP)`;
  const variant = await prisma.productVariant.create({
    data: { productId, variantName: 'Fixture', price: 100000, stockQuantity: 20 },
  });
  const stock = async () => (await prisma.productVariant.findUnique({ where: { id: variant.id } })).stockQuantity;
  const stockTo = stockQuantity => prisma.productVariant.update({ where: { id: variant.id }, data: { stockQuantity } });
  async function reservedOrder({ expired = false } = {}) {
    const createdAt = new Date(Date.now() - (expired ? 31 * 60_000 : 0));
    return prisma.$transaction(async tx => {
      await tx.productVariant.update({ where: { id: variant.id }, data: { stockQuantity: { decrement: 1 } } });
      return tx.order.create({ data: {
        customerId: actors.CUSTOMER, orderCode: randomUUID(), receiverName: 'Fixture', receiverPhone: '0000000000',
        deliveryType: 'PICKUP', paymentMethod: 'VNPAY', totalAmount: 100000, createdAt,
        paymentExpiresAt: new Date(createdAt.getTime() + 30 * 60_000),
        orderDetails: { create: { productId, variantId: variant.id, productName: 'Fixture', unitPrice: 100000,
          quantity: 1, subTotal: 100000 } },
      } });
    });
  }
  const attempt = (order, status = 'PENDING_CONFIRMATION') => prisma.paymentTransaction.create({ data: {
    orderId: order.id, provider: 'VNPAY', reference: randomUUID().replaceAll('-', ''), amount: 100000,
    createdAt: order.createdAt, expiresAt: order.paymentExpiresAt, status,
  } });

  const fresh = await reservedOrder();
  assert.equal((await cancel(fresh.id, 'OTHER')).http, 404);
  assert.equal((await payment(fresh.id, 'OTHER')).http, 404);
  for (const status of ['PROCESSING', 'SHIPPING', 'READY_FOR_PICKUP', 'COMPLETED']) {
    assert.equal((await adminStatus(fresh.id, status)).code, 'VNPAY_UNPAID');
  }
  const beforeManual = await stock();
  const manual = await Promise.all([cancel(fresh.id), adminStatus(fresh.id, 'CANCELED', 'STAFF')]);
  assert.deepEqual(manual.map(result => result.http).sort(), [200, 400]);
  assert.equal(await stock(), beforeManual + 1);

  const live = await reservedOrder();
  const livePayment = await attempt(live);
  const beforeLive = await stock();
  assert.equal((await cancel(live.id)).data.orderStatus, 'CANCELED');
  assert.equal((await payment(live.id)).data.requiresReview, true);
  assert.equal(await stock(), beforeLive + 1);
  assert.equal((await cancel(live.id)).code, 'ORDER_NOT_CANCELABLE');
  assert.equal((await request('/payments/vnpay/checkout', 'POST', 'CUSTOMER', { orderId: live.id })).http, 409);

  const emptyExpired = await reservedOrder({ expired: true });
  const beforeWorker = await stock();
  stopWorker = startVnpayExpiryWorker();
  for (let poll = 0; poll < 50; poll++) {
    if ((await prisma.order.findUnique({ where: { id: emptyExpired.id } })).orderStatus === 'CANCELED') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  stopWorker();
  assert.equal((await payment(emptyExpired.id)).data.orderStatus, 'CANCELED');
  assert.equal(await stock(), beforeWorker + 1);

  const unknown = await reservedOrder({ expired: true });
  const pending = await attempt(unknown);
  const missing = await attempt(unknown, 'FAILED');
  const beforeUnknown = await stock();
  const payState = (await payment(unknown.id)).data;
  assert.equal(payState.requiresReview, true);
  assert.equal(payState.paymentStatus, 'UNPAID');
  assert.equal(payState.orderStatus, 'PENDING');
  assert.equal(payState.attempts.length, 2);
  const adminList = await request('/orders/admin', 'GET', 'ADMIN');
  const listed = adminList.data.find(order => order.id === unknown.id);
  assert.equal(listed.requiresReview, true);
  assert.equal(Object.hasOwn(listed, 'paymentTransactions'), false);
  const staffDetail = await request(`/orders/admin/${unknown.id}`, 'GET', 'STAFF');
  assert.equal(staffDetail.data.requiresReview, true);
  assert.equal(Object.hasOwn(staffDetail.data, 'paymentTransactions'), false);
  assert.equal((await request('/orders/admin', 'GET')).http, 403);
  assert.equal((await request(`/orders/admin/${unknown.id}`, 'GET')).http, 403);
  const expiredCheckout = await request('/payments/vnpay/checkout', 'POST', 'CUSTOMER', { orderId: unknown.id });
  assert.equal(expiredCheckout.code, 'PAYMENT_EXPIRED');

  async function ipn(order, transaction, responseCode, transactionStatus, providerTransactionId = '0') {
    const callback = new URLSearchParams(Object.entries({
      vnp_Amount: '10000000', vnp_BankCode: 'NCB',
      vnp_PayDate: vnpDate(new Date(order.createdAt.getTime() + 5000)),
      vnp_ResponseCode: responseCode, vnp_TmnCode: 'TESTVN01', vnp_TransactionNo: providerTransactionId,
      vnp_TransactionStatus: transactionStatus, vnp_TxnRef: transaction.reference,
    }).sort(([a], [b]) => a < b ? -1 : 1));
    callback.set('vnp_SecureHash', createHmac('sha512', secret).update(callback.toString()).digest('hex'));
    const response = await httpFetch(`${base}/payments/vnpay/ipn?${callback}`);
    assert.equal((await response.json()).RspCode, '00');
  }

  await ipn(live, livePayment, '00', '00', '12888003');
  const canceledPayment = (await payment(live.id)).data;
  assert.equal(canceledPayment.orderStatus, 'CANCELED');
  assert.equal(canceledPayment.paymentStatus, 'UNPAID');
  assert.equal(canceledPayment.requiresReview, true);
  assert.equal(canceledPayment.attempts[0].status, 'SUCCEEDED');
  assert.equal(await stock(), beforeUnknown);

  // Worker eligibility is based on the order, even while an attempt remains pending.
  const batches = await Promise.all([processExpiredOrders(), processExpiredOrders()]);
  assert.equal(batches.reduce((sum, batch) => sum + batch.canceled, 0), 1);
  assert.equal(await stock(), beforeUnknown + 1);
  const expiredOrder = (await payment(unknown.id)).data;
  assert.equal(expiredOrder.orderStatus, 'CANCELED');
  assert.equal(expiredOrder.paymentStatus, 'UNPAID');
  assert.equal(expiredOrder.attempts.find(item => item.reference === pending.reference).status, 'PENDING_CONFIRMATION');
  assert.equal(expiredOrder.attempts.find(item => item.reference === missing.reference).status, 'FAILED');
  await ipn(unknown, pending, '00', '00', '12888004');
  const expiredWithReceipt = (await payment(unknown.id)).data;
  assert.equal(expiredWithReceipt.orderStatus, 'CANCELED');
  assert.equal(expiredWithReceipt.paymentStatus, 'UNPAID');
  assert.equal(expiredWithReceipt.attempts.find(item => item.reference === pending.reference).status, 'SUCCEEDED');
  assert.equal((await request(`/orders/admin/${unknown.id}`, 'GET', 'ADMIN')).data.requiresReview, true);
  assert.equal(await stock(), beforeUnknown + 1);

  const paid = await reservedOrder({ expired: true });
  const captured = await attempt(paid);
  await ipn(paid, captured, '00', '00', '12888001');
  const beforePaid = await stock();
  assert.equal((await processExpiredOrders()).scanned, 0);
  assert.equal((await payment(paid.id)).data.paymentStatus, 'PAID');
  assert.equal((await cancel(paid.id)).code, 'VNPAY_ALREADY_PAID');
  assert.equal((await adminStatus(paid.id, 'CANCELED', 'ADMIN')).code, 'VNPAY_ALREADY_PAID');
  assert.equal((await adminStatus(paid.id, 'CANCELED', 'STAFF')).code, 'VNPAY_ALREADY_PAID');
  assert.equal((await adminStatus(paid.id, 'PROCESSING')).http, 200);
  assert.equal(await stock(), beforePaid);

  const racing = await reservedOrder({ expired: true });
  const racingPayment = await attempt(racing);
  const beforeRace = await stock();
  const [batch] = await Promise.all([processExpiredOrders(), ipn(racing, racingPayment, '00', '00', '12888002')]);
  const raced = (await payment(racing.id)).data;
  assert.equal(raced.attempts[0].status, 'SUCCEEDED');
  assert.equal(raced.orderStatus, batch.canceled ? 'CANCELED' : 'PENDING');
  assert.equal(raced.paymentStatus, batch.canceled ? 'UNPAID' : 'PAID');
  assert.equal(await stock(), beforeRace + batch.canceled);

  const processing = await reservedOrder({ expired: true });
  await prisma.order.update({ where: { id: processing.id }, data: { orderStatus: 'PROCESSING' } });
  const inTime = await reservedOrder();
  const manualRace = await reservedOrder({ expired: true });
  const beforeManualRace = await stock();
  await Promise.all([processExpiredOrders(), adminStatus(manualRace.id, 'CANCELED')]);
  const untouched = await prisma.order.findMany({ where: { id: { in: [processing.id, inTime.id] } } });
  assert.equal(untouched.find(order => order.id === processing.id).orderStatus, 'PROCESSING');
  assert.equal(untouched.find(order => order.id === inTime.id).orderStatus, 'PENDING');
  assert.equal((await payment(manualRace.id)).data.orderStatus, 'CANCELED');
  assert.equal(await stock(), beforeManualRace + 1);
  assert.equal(outboundCalls, 0);

  const carts = {};
  for (const actor of ['CUSTOMER', 'OTHER']) {
    carts[actor] = await prisma.cart.create({ data: { userId: actors[actor] } });
  }
  const fill = actor => prisma.cartItem.create({ data: { cartId: carts[actor].id, variantId: variant.id, quantity: 1 } });
  const order = (actor, paymentMethod) => request('/orders', 'POST', actor,
    { receiverName: 'Fixture', receiverPhone: '0911111111', deliveryType: 'PICKUP', paymentMethod });
  await fill('CUSTOMER');
  const beforeDouble = await stock();
  const sameCart = await Promise.all([order('CUSTOMER', 'COD'), order('CUSTOMER', 'VNPAY')]);
  assert.deepEqual(sameCart.map(result => result.http).sort(), [201, 400]);
  assert.equal(await stock(), beforeDouble - 1);

  await stockTo(1);
  await fill('CUSTOMER');
  await fill('OTHER');
  const lastItem = await Promise.all([order('CUSTOMER', 'COD'), order('OTHER', 'COD')]);
  assert.deepEqual(lastItem.map(result => result.http).sort(), [201, 400]);
  assert.equal(await stock(), 0);
  const cod = lastItem.find(result => result.http === 201).data.order;
  assert.equal(cod.paymentExpiresAt, null);
  assert.equal((await processExpiredOrders()).scanned, 0);
  assert.equal((await prisma.order.findUnique({ where: { id: cod.id } })).orderStatus, 'PENDING');
  assert.equal((await request(`/orders/admin/${cod.id}`, 'GET', 'STAFF')).data.requiresReview, false);
  assert.equal((await adminStatus(cod.id, 'PROCESSING')).http, 200);
  const codCanceled = await Promise.all([adminStatus(cod.id, 'CANCELED'), adminStatus(cod.id, 'CANCELED')]);
  assert.deepEqual(codCanceled.map(result => result.http).sort(), [200, 400]);
  assert.equal(await stock(), 1);

  const blocked = await reservedOrder();
  for (const status of ['SHIPPING', 'READY_FOR_PICKUP', 'COMPLETED']) {
    await prisma.order.update({ where: { id: blocked.id }, data: { orderStatus: status } });
    assert.equal((await cancel(blocked.id)).code, 'ORDER_NOT_CANCELABLE');
    assert.equal((await adminStatus(blocked.id, 'CANCELED')).code, 'ORDER_NOT_CANCELABLE');
  }
  await prisma.order.update({ where: { id: blocked.id }, data: { paymentMethod: 'COD', paymentExpiresAt: null,
    paymentStatus: 'PAID', orderStatus: 'PENDING' } });
  assert.equal((await cancel(blocked.id)).code, 'ORDER_ALREADY_PAID');
  assert.equal((await adminStatus(blocked.id, 'CANCELED')).code, 'ORDER_ALREADY_PAID');
});
