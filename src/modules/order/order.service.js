const { randomBytes } = require("node:crypto");
const prisma = require("../../config/db");
const logger = require("../../config/logger");
const { sendEmail } = require("../email/email.service");
const { orderError, assertDirectCancellation, lockOrder, cancelAndRestoreStock } = require("./order.persistence");
const { reviewAttemptSelect, requiresReview } = require("../payment/payment-review");

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const formatVnd = (amount = 0) => `${Number(amount || 0).toLocaleString("vi-VN")} ₫`;

function buildOrderConfirmationEmailHtml(order) {
  const deliveryLabel =
    order.deliveryType === "SHIPPING"
      ? `Giao tận nơi — ${escapeHtml(order.deliveryAddress || "")}`
      : "Nhận tại cửa hàng — Xưởng Gốm Sứ Nghệ Thuật Hữu Nhật (Đào Xá, Phú Thọ, Việt Nam)";

  const itemsHtml = (order.orderDetails || [])
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #e5d8cb;font-size:14px;color:#2b221b;">
          <strong>${escapeHtml(item.productName)}</strong>
          ${item.classification ? `<div style="font-size:12px;color:#7e6c5e;">Phân loại: ${escapeHtml(item.classification)}</div>` : ""}
        </td>
        <td align="center" style="padding:10px 8px;border-bottom:1px solid #e5d8cb;font-size:14px;color:#5e4f43;white-space:nowrap;">
          × ${Number(item.quantity || 1)}
        </td>
        <td align="right" style="padding:10px 0;border-bottom:1px solid #e5d8cb;font-size:14px;font-weight:bold;color:#2b221b;white-space:nowrap;">
          ${escapeHtml(formatVnd(item.subTotal))}
        </td>
      </tr>`
    )
    .join("");

  const shippingText = order.shippingFee > 0 ? formatVnd(order.shippingFee) : "Miễn phí";

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Xác nhận đơn hàng ${escapeHtml(order.orderCode)}</title>
</head>
<body style="margin:0;padding:0;background-color:#faf6f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#2b221b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#faf6f0;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#f5eee6;border:1px solid #e5d8cb;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 20px 32px;border-bottom:1px solid #e5d8cb;text-align:center;background-color:#f0e7dc;">
              <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#c2652a;font-weight:bold;margin-bottom:6px;">
                Gốm Sứ Nghệ Thuật Hữu Nhật
              </div>
              <h1 style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:1.35;color:#2b221b;">
                Xác Nhận Đơn Hàng
              </h1>
              <p style="margin:8px 0 0 0;font-size:13px;color:#5e4f43;">
                Mã đơn hàng: <strong style="color:#c2652a;">${escapeHtml(order.orderCode)}</strong>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border:1px solid #e5d8cb;border-radius:12px;margin-bottom:20px;">
                <tr>
                  <td style="padding:16px 20px;font-size:13px;line-height:1.7;color:#5e4f43;">
                    <div><strong style="color:#2b221b;">Người nhận:</strong> ${escapeHtml(order.receiverName)}</div>
                    <div><strong style="color:#2b221b;">Số điện thoại:</strong> ${escapeHtml(order.receiverPhone)}</div>
                    <div><strong style="color:#2b221b;">Hình thức nhận hàng:</strong> ${deliveryLabel}</div>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:16px;">
                <thead>
                  <tr>
                    <th align="left" style="padding:0 0 8px 0;border-bottom:2px solid #e5d8cb;font-size:12px;text-transform:uppercase;color:#7e6c5e;">Tác phẩm</th>
                    <th align="center" style="padding:0 8px 8px 8px;border-bottom:2px solid #e5d8cb;font-size:12px;text-transform:uppercase;color:#7e6c5e;">SL</th>
                    <th align="right" style="padding:0 0 8px 0;border-bottom:2px solid #e5d8cb;font-size:12px;text-transform:uppercase;color:#7e6c5e;">Thành tiền</th>
                  </tr>
                </thead>
                <tbody>
                  ${itemsHtml}
                </tbody>
              </table>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;color:#5e4f43;">
                <tr>
                  <td style="padding:6px 0;">Phí vận chuyển</td>
                  <td align="right" style="padding:6px 0;font-weight:bold;color:#2b221b;">${escapeHtml(shippingText)}</td>
                </tr>
                <tr>
                  <td style="padding:10px 0 0 0;border-top:1px solid #e5d8cb;font-size:16px;font-weight:bold;color:#2b221b;">Tổng thanh toán</td>
                  <td align="right" style="padding:10px 0 0 0;border-top:1px solid #e5d8cb;font-size:18px;font-weight:bold;color:#c2652a;">${escapeHtml(formatVnd(order.totalAmount))}</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px 24px 32px;border-top:1px solid #e5d8cb;text-align:center;font-size:12px;line-height:1.6;color:#7e6c5e;">
              Cảm ơn Quý khách đã đồng hành cùng Gốm Sứ Nghệ Thuật Hữu Nhật.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

const reviewAttempts = { select: reviewAttemptSelect };

function withPaymentReview({ paymentTransactions, ...order }, now) {
  return { ...order, requiresReview: requiresReview(order, paymentTransactions, now) };
}

const getAllOrders = async () => {
  const orders = await prisma.order.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      paymentTransactions: reviewAttempts,
      customer: { select: { name: true, email: true } },
      orderDetails: {
        include: {
          product: { select: { id: true, name: true, isReturnable: true } },
          variant: {
            include: {
              images: {
                orderBy: [
                  { isPrimary: "desc" },
                  { displayOrder: "asc" },
                ],
                take: 1,
              },
            },
          },
        },
      },
    },
  });

  const now = new Date();
  return orders.map(order => withPaymentReview(order, now));
};

const getOrderDetail = async (id) => {
  const order = await prisma.order.findUnique({
    where: { id },
    include: {
      paymentTransactions: reviewAttempts,
      customer: { select: { name: true, email: true } },
      orderDetails: {
        include: {
          product: { select: { id: true, name: true, isReturnable: true } },
          variant: {
            include: {
              images: {
                orderBy: [
                  { isPrimary: "desc" },
                  { displayOrder: "asc" },
                ],
                take: 1,
              },
            },
          },
        },
      },
    },
  });

  if (!order) {
    const error = new Error("Không tìm thấy đơn hàng");
    error.status = 404;
    throw error;
  }

  return withPaymentReview(order);
};

const updateOrderStatus = async (id, data) => {
  return prisma.$transaction(async tx => {
    const order = await lockOrder(tx, id);
    if (!order) throw orderError(404, "Không tìm thấy đơn hàng");
    if (data.orderStatus === "CANCELED") {
      assertDirectCancellation(order);
      return cancelAndRestoreStock(tx, order, data.cancelReason);
    }
    if (order.paymentMethod === "VNPAY" && order.paymentStatus !== "PAID") {
      throw orderError(409, "Đơn VNPay chưa thanh toán.", "VNPAY_UNPAID");
    }
    if (["COMPLETED", "CANCELED"].includes(order.orderStatus)) {
      throw orderError(400,
        `Đơn hàng đã ở trạng thái ${order.orderStatus === "COMPLETED" ? "Đã hoàn thành" : "Đã hủy"}, không thể thay đổi trạng thái nữa`);
    }
    if (data.orderStatus === "READY_FOR_PICKUP" && order.deliveryType !== "PICKUP") {
      throw orderError(400, "Trạng thái Chờ nhận tại cửa hàng chỉ áp dụng cho đơn PICKUP");
    }

    const { orderStatus, shippingProvider, trackingCode, cancelReason } = data;
    const updateData = { orderStatus, shippingProvider, trackingCode, cancelReason };
    if (data.orderStatus === "SHIPPING" && !order.shippedAt) updateData.shippedAt = new Date();
    if (data.orderStatus === "COMPLETED") {
      if (!order.completedAt) updateData.completedAt = new Date();
      if (order.paymentMethod !== "VNPAY") updateData.paymentStatus = "PAID";
    }
    return tx.order.update({ where: { id }, data: updateData });
  });
};

const updatePaymentStatus = async (id, paymentStatus) => {
  // Kéo lên để đảm bảo ID có thật
  const order = await getOrderDetail(id);
  if (order.paymentMethod === "VNPAY") {
    const error = new Error("Chỉ kết quả đã xác minh từ VNPay mới được cập nhật thanh toán.");
    error.status = 409;
    throw error;
  }

  const updatedOrder = await prisma.order.update({
    where: { id },
    data: { paymentStatus },
  });

  return updatedOrder;
};

// ==========================================
// NHÓM 2: DÀNH CHO CUSTOMER
// ==========================================

const createOrder = async (customerId, data) => {
  if (!["COD", "VNPAY"].includes(data.paymentMethod)) {
    const error = new Error("Phương thức thanh toán không hợp lệ.");
    error.status = 400;
    throw error;
  }
  // Dùng transaction để đảm bảo toàn vẹn dữ liệu: Tính tiền -> Tạo đơn -> Xóa giỏ hàng
  const createdOrder = await prisma.$transaction(async (tx) => {
    // 1. Kiểm tra giỏ hàng của user
    const [cartLock] = await tx.$queryRaw`SELECT "id" FROM "Cart" WHERE "userId" = ${customerId} FOR UPDATE`;
    if (!cartLock) throw orderError(400, "Giỏ hàng của bạn đang trống");
    await tx.$queryRaw`SELECT "id" FROM "CartItem" WHERE "cartId" = ${cartLock.id} ORDER BY "id" FOR UPDATE`;
    const selectedIds = data.cartItemIds ? [...new Set(data.cartItemIds)] : null;
    const cart = await tx.cart.findUnique({
      where: { userId: customerId },
      include: {
        cartItems: {
          where: selectedIds ? { id: { in: selectedIds } } : undefined,
          include: {
            variant: { include: { product: { select: { name: true, isActive: true } } } },
          },
        },
      },
    });

    if (selectedIds && cart?.cartItems.length !== selectedIds.length) {
      throw orderError(400, "Một số món đã chọn không còn trong giỏ hàng.");
    }
    if (!cart || cart.cartItems.length === 0) {
      const error = new Error("Giỏ hàng của bạn đang trống");
      error.status = 400;
      throw error;
    }

    let targetItems = cart.cartItems;
    if (Array.isArray(data.cartItemIds)) {
      const selectedSet = new Set(data.cartItemIds);
      targetItems = cart.cartItems.filter((item) => selectedSet.has(item.id));
      if (targetItems.length === 0) {
        const error = new Error("Không tìm thấy sản phẩm đã chọn trong giỏ hàng");
        error.status = 400;
        throw error;
      }
    }

    // 2. Kiểm tra tồn kho & Tính toán tiền từ DB để chống fake giá từ frontend
    let totalAmount = 0;
    const orderDetailsData = [];

    for (const item of targetItems) {
      const variant = item.variant;
      if (!variant) {
        const error = new Error("Phân loại sản phẩm không tồn tại");
        error.status = 404;
        throw error;
      }

      if (!variant.product.isActive) {
        throw orderError(400, `Tác phẩm '${variant.product.name}' hiện không còn kinh doanh.`);
      }

      // Kiểm tra tồn kho nghiêm ngặt
      if (variant.stockQuantity < item.quantity || variant.stockQuantity <= 0) {
        const error = new Error(
          `Tác phẩm '${variant.product.name}' chỉ còn ${variant.stockQuantity} sản phẩm trong kho, không đủ số lượng để đặt hàng.`
        );
        error.status = 400;
        throw error;
      }

      const unitPrice = variant.price;
      const subTotal = unitPrice * item.quantity;
      totalAmount += subTotal;

      orderDetailsData.push({
        productId: variant.productId,
        variantId: variant.id,
        productName: variant.product.name,
        classification: variant.variantName,
        unitPrice: unitPrice,
        quantity: item.quantity,
        subTotal: subTotal,
      });
    }

    // Cộng phí ship (giả sử shipping = 50k, pickup = 0)
    const shippingFee = data.deliveryType === "SHIPPING" ? 50000 : 0;
    totalAmount += shippingFee;

    // 3 & 4. Tạo Order và Snapshot vào OrderDetail
    const orderCode = `ORD-${Date.now()}-${randomBytes(6).toString("hex")}`;
    const paymentStart = new Date();
    const vnpayTiming = data.paymentMethod === "VNPAY"
      ? { createdAt: paymentStart, paymentExpiresAt: new Date(paymentStart.getTime() + 30 * 60_000) }
      : {};
    const newOrder = await tx.order.create({
      data: {
        orderCode: orderCode,
        customerId: customerId,
        receiverName: data.receiverName,
        receiverPhone: data.receiverPhone,
        deliveryType: data.deliveryType,
        deliveryAddress: data.deliveryAddress,
        paymentMethod: data.paymentMethod,
        paymentStatus: "UNPAID",
        ...vnpayTiming,
        shippingFee: shippingFee,
        totalAmount: totalAmount,
        orderDetails: {
          create: orderDetailsData,
        },
      },
      include: { orderDetails: true },
    });

    // 5. Cập nhật giảm tồn kho cho từng biến thể một cách an toàn (Atomic decrement)
    for (const item of [...targetItems].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
      const reserved = await tx.productVariant.updateMany({
        where: { id: item.variantId, stockQuantity: { gte: item.quantity }, product: { isActive: true } },
        data: {
          stockQuantity: {
            decrement: item.quantity,
          },
        },
      });
      if (!reserved.count) throw orderError(400, "Sản phẩm không còn đủ tồn kho.");
    }

    // 5. Tự động lưu địa chỉ giao hàng vào Sổ địa chỉ (UserAddress) nếu chưa tồn tại
    if (data.deliveryType === "SHIPPING" && data.deliveryAddress && data.deliveryAddress.trim()) {
      try {
        const trimmedAddress = data.deliveryAddress.trim();
        const existingAddress = await tx.userAddress.findFirst({
          where: {
            userId: customerId,
            addressDetail: trimmedAddress,
          },
        });

        if (!existingAddress) {
          const count = await tx.userAddress.count({
            where: { userId: customerId },
          });

          await tx.userAddress.create({
            data: {
              userId: customerId,
              receiverName: data.receiverName || "Quý khách",
              receiverPhone: data.receiverPhone || "",
              addressDetail: trimmedAddress,
              isDefault: count === 0, // Địa chỉ đầu tiên sẽ là mặc định
            },
          });
        }
      } catch (addrErr) {
        console.warn("Không thể tự động lưu UserAddress khi tạo đơn:", addrErr?.message);
      }
    }

    // 6. Chỉ xóa những item đã đặt khỏi giỏ hàng (giữ lại các món chưa chọn và vỏ Cart)
    await tx.cartItem.deleteMany({
      where: { cartId: cart.id, id: { in: targetItems.map(item => item.id) } },
    });

    // Trả về đơn hàng vừa tạo
    return newOrder;
  });

  try {
    const customer = await prisma.user.findUnique({
      where: { id: customerId },
      select: { email: true },
    });
    if (customer?.email) {
      await sendEmail({
        to: customer.email,
        subject: `Xác nhận đơn hàng ${createdOrder.orderCode} - Gốm Sứ Hữu Nhật`,
        html: buildOrderConfirmationEmailHtml(createdOrder),
      });
    }
  } catch (mailErr) {
    logger.error(
      `Không thể gửi email xác nhận đơn hàng ${createdOrder.orderCode}: ${mailErr?.message || "Unknown error"}`
    );
  }

  return createdOrder;
};

const getMyOrders = async (userId, query = {}) => {
  const { search, orderStatus, paymentStatus } = query;

  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.max(parseInt(query.limit, 10) || 10, 1);
  const skip = (page - 1) * limit;

  const where = { customerId: userId };

  if (orderStatus) {
    where.orderStatus = orderStatus;
  }

  if (paymentStatus) {
    where.paymentStatus = paymentStatus;
  }

  if (search && search.trim() !== "") {
    const keyword = search.trim();

    where.OR = [
      {
        orderCode: {
          contains: keyword,
          mode: "insensitive",
        },
      },
      {
        orderDetails: {
          some: {
            productName: {
              contains: keyword,
              mode: "insensitive",
            },
          },
        },
      },
    ];
  }

  const [orders, total] = await prisma.$transaction([
    prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
      include: {
        orderDetails: {
          include: {
            product: { select: { id: true, name: true, isReturnable: true } },
            review: true,
            variant: {
              include: {
                images: {
                  where: { isPrimary: true },
                  take: 1,
                },
              },
            },
          },
        },
      },
    }),
    prisma.order.count({ where }),
  ]);

  return {
    orders,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
};

const getMyOrderDetail = async (userId, orderId) => {
  const order = await prisma.order.findFirst({
    where: {
      id: orderId,
      customerId: userId,
    },
    include: {
      orderDetails: {
        include: {
          product: { select: { id: true, name: true, isReturnable: true } },
          review: true,
          variant: {
            include: {
              images: true,
            },
          },
        },
      },
    },
  });

  if (!order) {
    const error = new Error("Không tìm thấy đơn hàng");
    error.status = 404;
    throw error;
  }

  return order;
};

const cancelMyOrder = async (id, customerId) => {
  return prisma.$transaction(async tx => {
    const order = await lockOrder(tx, id);
    if (!order || order.customerId !== customerId) throw orderError(404, "Không tìm thấy đơn hàng");
    assertDirectCancellation(order);
    return cancelAndRestoreStock(tx, order, "Khách hàng tự hủy đơn");
  });
};

// ==========================================
// THỐNG KÊ TỔNG QUAN HỆ THỐNG (DASHBOARD STATS)
// ==========================================
const getDashboardStats = async () => {
  const oneWeekAgo = new Date();
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

  const [
    totalOrders,
    pendingOrders,
    shippingOrders,
    pickupOrders,
    completedOrders,
    revenueThisWeekAgg,
    refundThisWeekAgg,
    totalProducts,
    activeProducts,
    totalCategories,
    totalReviews,
    totalUsers,
    recentOrders,
  ] = await Promise.all([
    prisma.order.count(),
    prisma.order.count({ where: { orderStatus: "PENDING" } }),
    prisma.order.count({ where: { orderStatus: "SHIPPING" } }),
    prisma.order.count({ where: { deliveryType: "PICKUP" } }),
    prisma.order.count({ where: { orderStatus: "COMPLETED" } }),
    prisma.order.aggregate({
      _sum: { totalAmount: true },
      where: {
        createdAt: { gte: oneWeekAgo },
        OR: [
          { orderStatus: "COMPLETED" },
          { paymentStatus: "PAID" },
        ],
      },
    }),
    prisma.refund.aggregate({
      _sum: { refundAmount: true },
      where: {
        createdAt: { gte: oneWeekAgo },
      },
    }),
    prisma.product.count(),
    prisma.product.count({ where: { isActive: true } }),
    prisma.category.count(),
    prisma.review.count(),
    prisma.user.count(),
    prisma.order.findMany({
      take: 5,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        receiverName: true,
        totalAmount: true,
        orderStatus: true,
        createdAt: true,
        customer: { select: { name: true } },
      },
    }),
  ]);

  const grossRevenue = revenueThisWeekAgg._sum?.totalAmount || 0;
  const totalRefunded = refundThisWeekAgg._sum?.refundAmount || 0;
  const netRevenue = Math.max(0, grossRevenue - totalRefunded);

  return {
    revenueThisWeek: netRevenue,
    grossRevenueThisWeek: grossRevenue,
    refundThisWeek: totalRefunded,
    totalOrders,
    completedOrders,
    pendingOrders,
    shippingOrders,
    pickupOrders,
    totalProducts,
    activeProducts,
    totalCategories,
    totalReviews,
    totalUsers,
    recentOrders,
  };
};

module.exports = {
  // Admin
  getAllOrders,
  getOrderDetail,
  updateOrderStatus,
  updatePaymentStatus,
  getDashboardStats,
  // Customer
  createOrder,
  getMyOrders,
  getMyOrderDetail,
  cancelMyOrder,
};
