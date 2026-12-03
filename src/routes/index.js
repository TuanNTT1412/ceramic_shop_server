const express = require("express");
const rateLimit = require("express-rate-limit");
const authRoute = require("../modules/auth/auth.route");
const orderRoute = require("../modules/order/order.route");
const productRoute = require("../modules/product/product.route");
const attributeRoute = require("../modules/attribute/attribute.route");
const categoryRoute = require("../modules/category/category.route");
const cartRoute = require("../modules/cart/cart.route");
const userRoute = require("../modules/user/user.route");
const reviewRoute = require("../modules/review/review.route");
const returnRoute = require("../modules/return/return.route");
const paymentRoute = require("../modules/payment/payment.route");
const newsletterRoute = require("../modules/newsletter/newsletter.route");
const policyRoute = require("../modules/policy/policy.route");
const chatRoute = require("../modules/chat/chat.route");

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { success: false, message: "Quá nhiều request, thử lại sau" },
});

router.use("/auth", authLimiter, authRoute);
router.use("/users", userRoute);
router.use("/orders", orderRoute);
router.use("/products", productRoute);
router.use("/attributes", attributeRoute);
router.use("/categories", categoryRoute);
router.use("/cart", cartRoute);
router.use("/reviews", reviewRoute);
router.use("/returns", returnRoute);
router.use("/payments", paymentRoute);
router.use("/newsletter", newsletterRoute.publicRouter);
router.use("/admin/newsletter", newsletterRoute.adminRouter);
router.use("/policies", policyRoute.publicRouter);
router.use("/admin/policies", policyRoute.adminRouter);
router.use("/chat", chatRoute);

module.exports = router;
