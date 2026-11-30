const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { authenticate } = require('../../middlewares/auth.middleware');
const validate = require('../../middlewares/validate.middleware');
const controller = require('./payment.controller');
const { checkoutSchema, referenceSchema } = require('./payment.validation');

const paymentLimitOptions = {
  windowMs: 60_000,
  limit: 20,
  message: { success: false, message: 'Quá nhiều yêu cầu thanh toán. Vui lòng thử lại sau.' },
};
const paymentRequests = rateLimit(paymentLimitOptions);
const returnResolutions = rateLimit(paymentLimitOptions);

router.use('/vnpay', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.post('/vnpay/checkout', paymentRequests, authenticate, validate(checkoutSchema), controller.checkout);
router.get('/vnpay/return', controller.paymentReturn);
router.post('/vnpay/return/resolve', returnResolutions, authenticate, validate(referenceSchema), controller.resolveReturn);
router.get('/vnpay/ipn', controller.ipn);
router.get('/vnpay/orders/:orderId', paymentRequests, authenticate, controller.orderPayment);

module.exports = router;
