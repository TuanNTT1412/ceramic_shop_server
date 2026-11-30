const service = require('./payment.service');
const logger = require('../../config/logger');
const { checkoutSchema } = require('./payment.validation');
const { paymentError } = require('./vnpay.util');

const ipnMessages = {
  '00': 'Confirm Success',
  '01': 'Order not found',
  '02': 'Order already confirmed',
  '04': 'Invalid amount',
  '97': 'Invalid Checksum',
  '99': 'Unknown error',
};

async function checkout(req, res) {
  const { created, data } = await service.startCheckout(req.user.userId, req.body.orderId, req.ip);
  res.status(created ? 201 : 200).json({ success: true, data });
}

async function ipn(req, res) {
  let code;
  try {
    const result = await service.acceptIpn(req.query);
    code = result.duplicate ? '02' : '00';
    if (result.requiresReview) logger.warn('VNPay IPN recorded a transaction that requires reconciliation');
  } catch (error) {
    code = error.ipnCode || '99';
    if (code === '99') logger.error('VNPay IPN could not be recorded');
  }
  res.status(200).json({ RspCode: code, Message: ipnMessages[code] });
}

async function paymentReturn(req, res) {
  const data = await service.readReturn(req.query);
  res.json({ success: true, data });
}

async function resolveReturn(req, res) {
  const data = await service.resolveReturn(req.user.userId, req.body.reference);
  res.json({ success: true, data });
}

async function orderPayment(req, res) {
  const parsed = checkoutSchema.safeParse({ orderId: req.params.orderId });
  if (!parsed.success) throw paymentError(400, 'INVALID_ORDER_ID', 'ID đơn hàng không hợp lệ.');
  const data = await service.getOrderPayment(req.user.userId, parsed.data.orderId);
  res.json({ success: true, data });
}

module.exports = { checkout, ipn, paymentReturn, resolveReturn, orderPayment };
