function orderError(status, message, appCode) {
  return Object.assign(new Error(message), { status, appCode });
}

function assertDirectCancellation(order) {
  if (order.paymentStatus === 'PAID') {
    const code = order.paymentMethod === 'VNPAY' ? 'VNPAY_ALREADY_PAID' : 'ORDER_ALREADY_PAID';
    throw orderError(409, 'Đơn đã thanh toán không thể hủy trực tiếp.', code);
  }
  if (order.paymentStatus !== 'UNPAID' || !['PENDING', 'PROCESSING'].includes(order.orderStatus)) {
    throw orderError(400, 'Chỉ có thể hủy đơn chưa thanh toán đang chờ xác nhận hoặc đang xử lý.', 'ORDER_NOT_CANCELABLE');
  }
}

async function lockOrder(tx, orderId) {
  await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
  return tx.order.findUnique({ where: { id: orderId } });
}

// Call only after locking the order and verifying it can still be canceled.
async function cancelAndRestoreStock(tx, order, cancelReason) {
  const canceled = await tx.order.update({
    where: { id: order.id },
    data: { orderStatus: 'CANCELED', cancelReason, canceledAt: new Date() },
  });
  const items = await tx.orderDetail.findMany({
    where: { orderId: order.id },
    select: { variantId: true, quantity: true },
  });
  for (const { variantId, quantity } of items.sort((a, b) => a.variantId.localeCompare(b.variantId))) {
    await tx.productVariant.update({
      where: { id: variantId }, data: { stockQuantity: { increment: quantity } },
    });
  }
  return canceled;
}

module.exports = { orderError, assertDirectCancellation, lockOrder, cancelAndRestoreStock };
