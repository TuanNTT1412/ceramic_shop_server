const prisma = require('../../config/db');
const { lockOrder } = require('../order/order.persistence');
const { PENDING, TERMINAL_NONPAYMENT, reviewAttemptSelect, requiresReview } = require('./payment-review');
const { callbackSchema } = require('./payment.validation');
const {
  paymentError, merchantConfig, checkoutConfig, newReference, gatewayAmount,
  canonicalParams, verifySignature, formatDate, parseDate, buildCheckoutUrl,
} = require('./vnpay.util');

const notFound = () => paymentError(404, 'PAYMENT_NOT_FOUND', 'Không tìm thấy giao dịch hoặc đơn hàng.', '01');
const invalidCallback = () => paymentError(400, 'INVALID_CALLBACK', 'Thông tin trả về từ VNPay không hợp lệ.', '97');
const invalidAmount = () => paymentError(400, 'INVALID_AMOUNT', 'Số tiền VNPay không khớp với đơn hàng.', '04');

function availableOrder(order) {
  return order?.paymentMethod === 'VNPAY' && order.orderStatus === 'PENDING' &&
    order.paymentStatus === 'UNPAID' && order.paymentExpiresAt;
}

async function startCheckout(customerId, orderId, ipAddress) {
  const config = checkoutConfig();
  return prisma.$transaction(async tx => {
    const order = await lockOrder(tx, orderId);
    if (!order || order.customerId !== customerId) throw notFound();
    if (!availableOrder(order) || order.totalAmount <= 0) {
      throw paymentError(409, 'ORDER_NOT_PAYABLE', 'Đơn hàng không thể thanh toán qua VNPay.');
    }
    const createdAt = new Date();
    // The gateway timestamps have second precision.
    if (formatDate(order.paymentExpiresAt) <= formatDate(createdAt)) {
      throw paymentError(409, 'PAYMENT_EXPIRED', 'Đơn hàng đã hết thời hạn thanh toán.');
    }
    const unresolved = await tx.paymentTransaction.findMany({
      where: { orderId, status: { in: [PENDING, 'SUCCEEDED'] } },
    });
    if (unresolved.length > 1 || unresolved.some(attempt => attempt.status === 'SUCCEEDED')) {
      throw paymentError(409, 'PAYMENT_ALREADY_OPEN', 'Đơn đã có giao dịch cần đối soát trước khi thanh toán lại.');
    }
    const outstanding = unresolved[0];
    const attempt = outstanding ?? await tx.paymentTransaction.create({
      data: {
        orderId, provider: 'VNPAY', reference: newReference(), amount: order.totalAmount,
        createdAt, expiresAt: order.paymentExpiresAt,
      },
    });
    return {
      created: !outstanding,
      data: {
        reference: attempt.reference,
        status: attempt.status,
        expiresAt: attempt.expiresAt,
        checkoutUrl: attempt.providerTransactionStatus ? null : buildCheckoutUrl(config, attempt, ipAddress),
      },
    };
  });
}

function authenticateCallback(raw) {
  const checked = callbackSchema.safeParse(raw);
  if (!checked.success) throw invalidCallback();
  const params = checked.data;
  const config = merchantConfig();
  if (params.vnp_TmnCode !== config.tmnCode ||
      !verifySignature(canonicalParams(params), params.vnp_SecureHash, config.secret)) {
    throw invalidCallback();
  }
  return params;
}

function verifyAmount(attempt, order, amount) {
  if (!amount || BigInt(amount) !== gatewayAmount(attempt.amount) || attempt.amount !== order.totalAmount) {
    throw invalidAmount();
  }
}

function gatewayResult(params) {
  const responseCode = params.vnp_ResponseCode;
  const transactionStatus = params.vnp_TransactionStatus;
  const providerId = params.vnp_TransactionNo;
  const providerTransactionId = providerId && !/^0+$/.test(providerId) ? providerId : null;
  const providerPaidAt = parseDate(params.vnp_PayDate);
  let status = PENDING;
  if (responseCode === '00' && transactionStatus === '00') {
    if (!providerTransactionId || (params.vnp_PayDate && !providerPaidAt)) throw invalidCallback();
    status = 'SUCCEEDED';
  } else if (transactionStatus === '02' && !['00', '07'].includes(responseCode)) {
    status = responseCode === '24' ? 'CANCELED' : responseCode === '11' ? 'EXPIRED' : 'FAILED';
  }
  return { status, responseCode, transactionStatus, providerTransactionId, providerPaidAt, bankCode: params.vnp_BankCode || null };
}

async function describe(tx, attempt, order) {
  const attempts = await tx.paymentTransaction.findMany({
    where: { orderId: order.id },
    select: reviewAttemptSelect,
  });
  return {
    reference: attempt.reference,
    transactionStatus: attempt.status,
    paymentStatus: order.paymentStatus,
    requiresReview: requiresReview(order, attempts),
  };
}

async function settle(params) {
  return prisma.$transaction(async tx => {
    const match = await tx.paymentTransaction.findUnique({
      where: { reference: params.vnp_TxnRef }, select: { id: true, orderId: true },
    });
    if (!match) throw notFound();
    const order = await lockOrder(tx, match.orderId);
    const attempt = await tx.paymentTransaction.findUnique({ where: { id: match.id } });
    if (order?.paymentMethod !== 'VNPAY' || attempt?.provider !== 'VNPAY') throw notFound();
    verifyAmount(attempt, order, params.vnp_Amount);
    const result = gatewayResult(params);

    if (attempt.providerTransactionId && result.providerTransactionId &&
        attempt.providerTransactionId !== result.providerTransactionId) {
      throw paymentError(409, 'GATEWAY_TRANSACTION_CONFLICT', 'Mã giao dịch VNPay không khớp.');
    }
    const repeated = attempt.status === 'SUCCEEDED' ||
      (TERMINAL_NONPAYMENT.has(attempt.status) && TERMINAL_NONPAYMENT.has(result.status) &&
        attempt.providerTransactionStatus === result.transactionStatus &&
        attempt.providerResponseCode === result.responseCode) ||
      (attempt.status === PENDING && result.status === PENDING &&
        attempt.providerTransactionStatus === result.transactionStatus &&
        attempt.providerResponseCode === result.responseCode);
    if (repeated) return { duplicate: true, ...await describe(tx, attempt, order) };

    const updated = await tx.paymentTransaction.update({
      where: { id: attempt.id },
      data: {
        status: result.status,
        providerTransactionId: result.providerTransactionId || attempt.providerTransactionId,
        providerResponseCode: result.responseCode,
        providerTransactionStatus: result.transactionStatus,
        bankCode: result.bankCode || attempt.bankCode,
        providerPaidAt: result.providerPaidAt || attempt.providerPaidAt,
      },
    });

    // A captured transaction can require review without reopening an order or accepting an out-of-window payment.
    const paidAt = result.providerPaidAt ?? new Date();
    const withinWindow = paidAt.getTime() >= Math.floor(attempt.createdAt.getTime() / 1000) * 1000 &&
      paidAt <= attempt.expiresAt && paidAt <= order.paymentExpiresAt;
    let settledOrder = order;
    if (result.status === 'SUCCEEDED' && availableOrder(order) && withinWindow) {
      settledOrder = await tx.order.update({
        where: { id: order.id }, data: { paymentStatus: 'PAID', paidAt },
      });
    }
    return { duplicate: false, ...await describe(tx, updated, settledOrder) };
  });
}

async function acceptIpn(query) {
  return settle(authenticateCallback(query));
}

async function readReturn(query) {
  const params = authenticateCallback(query);
  return readState(params.vnp_TxnRef, { amount: params.vnp_Amount });
}

function resolveReturn(customerId, reference) {
  if (!customerId) throw notFound();
  return readState(reference, { customerId, includeOrder: true });
}

function readState(reference, { customerId, amount, includeOrder = false }) {
  return prisma.$transaction(async tx => {
    const attempt = await tx.paymentTransaction.findFirst({
      where: { reference, provider: 'VNPAY', order: { customerId, paymentMethod: 'VNPAY' } },
      include: { order: true },
    });
    if (!attempt) throw notFound();
    if (amount !== undefined) verifyAmount(attempt, attempt.order, amount);
    const state = await describe(tx, attempt, attempt.order);
    if (!includeOrder) return state;
    return {
      ...state,
      orderId: attempt.order.id,
      orderStatus: attempt.order.orderStatus,
      paymentExpiresAt: attempt.order.paymentExpiresAt,
    };
  }, { isolationLevel: 'RepeatableRead' });
}

async function getOrderPayment(customerId, orderId) {
  return prisma.$transaction(async tx => {
    const order = await tx.order.findFirst({ where: { id: orderId, customerId, paymentMethod: 'VNPAY' } });
    if (!order) throw notFound();
    const attempts = await tx.paymentTransaction.findMany({
      where: { orderId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { reference: true, status: true, createdAt: true, expiresAt: true,
        providerResponseCode: true, providerTransactionStatus: true },
    });
    return {
      orderId,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      paidAt: order.paidAt,
      paymentExpiresAt: order.paymentExpiresAt,
      requiresReview: requiresReview(order, attempts),
      attempts: attempts.map(({ providerResponseCode, providerTransactionStatus, ...attempt }) => attempt),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

module.exports = { startCheckout, acceptIpn, readReturn, resolveReturn, getOrderPayment };
