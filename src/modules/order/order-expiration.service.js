const prisma = require('../../config/db');
const { lockOrder, cancelAndRestoreStock } = require('./order.persistence');

async function expireVnpayOrder(orderId, cutoff) {
  return prisma.$transaction(async tx => {
    const order = await lockOrder(tx, orderId);
    if (!order || order.paymentMethod !== 'VNPAY' || order.orderStatus !== 'PENDING' ||
        order.paymentStatus !== 'UNPAID' || !order.paymentExpiresAt || order.paymentExpiresAt > cutoff) {
      return false;
    }
    await cancelAndRestoreStock(tx, order, 'Đơn VNPay hết hạn thanh toán');
    return true;
  });
}

async function processExpiredOrders({ cursor, limit = 10 } = {}) {
  const cutoff = new Date();
  const orders = await prisma.order.findMany({
    where: {
      paymentMethod: 'VNPAY', paymentStatus: 'UNPAID', orderStatus: 'PENDING',
      paymentExpiresAt: { lte: cutoff },
      ...(cursor && { OR: [
        { paymentExpiresAt: { gt: cursor.paymentExpiresAt } },
        { paymentExpiresAt: cursor.paymentExpiresAt, id: { gt: cursor.id } },
      ] }),
    },
    select: { id: true, paymentExpiresAt: true },
    orderBy: [{ paymentExpiresAt: 'asc' }, { id: 'asc' }],
    take: limit,
  });
  const summary = { scanned: orders.length, canceled: 0, skipped: 0, failed: 0 };
  for (const order of orders) {
    try {
      if (await expireVnpayOrder(order.id, cutoff)) summary.canceled++;
      else summary.skipped++;
    } catch {
      summary.failed++;
    }
  }
  return { ...summary, nextCursor: orders.length === limit ? orders.at(-1) : undefined };
}

module.exports = { processExpiredOrders };
