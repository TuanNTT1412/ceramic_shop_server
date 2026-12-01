const logger = require('../../config/logger');
const { processExpiredOrders } = require('./order-expiration.service');

const SECRET_ENV_KEYS = ['DATABASE_URL', 'DIRECT_URL', 'RESEND_API_KEY', 'JWT_SECRET', 'VNP_HASH_SECRET'];

function sanitizeErrorMessage(rawMessage) {
  let msg = String(rawMessage || 'Unknown error');
  for (const envKey of SECRET_ENV_KEYS) {
    const val = process.env[envKey];
    if (val && val.length > 4) {
      msg = msg.split(val).join('[REDACTED]');
    }
  }
  msg = msg
    .replace(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s'"`]+/gi, '[REDACTED_DB_URL]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s/]+)@/gi, '$1[REDACTED]@')
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:re|sk|pk)_[A-Za-z0-9_]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\b(password|passwd|pwd|secret|token|api_?key|database_url|direct_url)\s*([:=])\s*[^\s,;'"`]+/gi, '$1$2[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  return msg.length > 300 ? `${msg.slice(0, 297)}...` : msg;
}

function formatWorkerError(error) {
  if (!error || typeof error !== 'object') {
    return `name=Error message="${sanitizeErrorMessage(error)}"`;
  }
  const name = error.name || 'Error';
  const code = error.code || error.errorCode;
  const message = sanitizeErrorMessage(error.message);
  return code
    ? `name=${name} code=${code} message="${message}"`
    : `name=${name} message="${message}"`;
}

function startVnpayExpiryWorker() {
  if (process.env.VNPAY_EXPIRY_WORKER_ENABLED !== 'true') return () => {};
  const configured = Number(process.env.VNPAY_EXPIRY_INTERVAL_MS);
  const interval = Number.isInteger(configured) && configured >= 10_000 && configured <= 3_600_000
    ? configured : 60_000;
  let stopped = false;
  let timer;
  let cursor;

  async function tick() {
    try {
      const result = await processExpiredOrders({ cursor });
      cursor = result.nextCursor;
      if (result.scanned) {
        logger.info(`VNPay expiry: scanned=${result.scanned} canceled=${result.canceled} skipped=${result.skipped} failed=${result.failed}`);
      }
    } catch (error) {
      logger.error(`VNPay expiry batch failed: ${formatWorkerError(error)}`);
    } finally {
      if (!stopped) timer = setTimeout(tick, interval).unref();
    }
  }

  timer = setTimeout(tick, 0).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

module.exports = { startVnpayExpiryWorker };
