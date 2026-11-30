const logger = require('../../config/logger');
const { processExpiredOrders } = require('./order-expiration.service');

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
    } catch {
      logger.error('VNPay expiry batch failed');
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
