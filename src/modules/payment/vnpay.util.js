const { createHmac, timingSafeEqual, randomBytes } = require('node:crypto');
const { isIP } = require('node:net');

const SANDBOX_ORIGIN = 'https://sandbox.vnpayment.vn';
const VERSION = '2.1.0';
const GMT7_MS = 7 * 60 * 60 * 1000;
const CALLBACK_HASH_FIELDS = new Set(['vnp_SecureHash', 'vnp_SecureHashType']);

function paymentError(status, appCode, message, ipnCode) {
  return Object.assign(new Error(message), { status, appCode, ipnCode });
}

const configError = () => paymentError(503, 'VNPAY_CONFIG', 'Cấu hình VNPay Sandbox chưa hợp lệ.');

function merchantConfig() {
  const tmnCode = process.env.VNPAY_TMN_CODE?.trim();
  const secret = process.env.VNPAY_HASH_SECRET?.trim();
  if (!tmnCode || !secret) throw configError();
  return { tmnCode, secret };
}

function configuredUrl(raw, sandboxOnly) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw configError();
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash ||
      (sandboxOnly ? url.origin !== SANDBOX_ORIGIN || !!url.search
        : url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw configError();
  }
  return url;
}

function checkoutConfig() {
  return {
    ...merchantConfig(),
    paymentUrl: configuredUrl(process.env.VNPAY_PAYMENT_URL, true),
    returnUrl: configuredUrl(process.env.VNPAY_RETURN_URL, false).href,
  };
}

const encode = value => encodeURIComponent(value).replace(/%20/g, '+');
const sign = (text, secret) => createHmac('sha512', secret).update(text, 'utf8').digest('hex');
const newReference = () => randomBytes(16).toString('hex');
const gatewayAmount = amount => BigInt(amount) * 100n;
const orderInfo = reference => `Thanh toan giao dich ${reference}`;

function canonicalParams(params) {
  return Object.keys(params).filter(key => !CALLBACK_HASH_FIELDS.has(key)).sort()
    .map(key => `${encode(key)}=${encode(params[key])}`).join('&');
}

function verifySignature(data, signature, secret) {
  if (typeof signature !== 'string' || !/^[a-f\d]{128}$/i.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(data, secret), 'hex'));
}

function formatDate(date) {
  return new Date(date.getTime() + GMT7_MS).toISOString().slice(0, 19).replace(/\D/g, '');
}

function parseDate(value) {
  if (!/^\d{14}$/.test(value ?? '')) return null;
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}+07:00`;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && formatDate(date) === value ? date : null;
}

function gatewayIp(address) {
  const value = address?.replace(/^::ffff:/, '');
  if (!value || !isIP(value)) throw paymentError(503, 'VNPAY_IP', 'Chưa xác định được địa chỉ IP cho VNPay.');
  return value;
}

function buildCheckoutUrl(config, attempt, ipAddress) {
  const params = {
    vnp_Version: VERSION, vnp_Command: 'pay', vnp_TmnCode: config.tmnCode,
    vnp_Amount: gatewayAmount(attempt.amount).toString(), vnp_CurrCode: 'VND',
    vnp_TxnRef: attempt.reference, vnp_OrderInfo: orderInfo(attempt.reference),
    vnp_OrderType: 'other', vnp_Locale: 'vn', vnp_ReturnUrl: config.returnUrl,
    vnp_IpAddr: gatewayIp(ipAddress), vnp_CreateDate: formatDate(attempt.createdAt),
    vnp_ExpireDate: formatDate(attempt.expiresAt),
  };
  const data = canonicalParams(params);
  return `${config.paymentUrl.href}?${data}&vnp_SecureHash=${sign(data, config.secret)}`;
}

module.exports = {
  paymentError, merchantConfig, checkoutConfig, newReference, gatewayAmount,
  canonicalParams, verifySignature, formatDate, parseDate, buildCheckoutUrl,
};
