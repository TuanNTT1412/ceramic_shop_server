const express = require('express');
const rateLimit = require('express-rate-limit');
const { Role } = require('@prisma/client');
const newsletterController = require('./newsletter.controller');
const validate = require('../../middlewares/validate.middleware');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const { subscribeSchema, sendNewsletterSchema } = require('./newsletter.validation');

const publicRouter = express.Router();
const adminRouter = express.Router();

const subscribeLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  message: { success: false, message: 'Quá nhiều yêu cầu đăng ký. Vui lòng thử lại sau.' },
});

// Public routes (/api/v1/newsletter/...)
publicRouter.post('/subscribe', subscribeLimiter, validate(subscribeSchema), newsletterController.subscribe);
publicRouter.get('/unsubscribe', newsletterController.unsubscribe);

// Admin routes (/api/v1/admin/newsletter/...)
const adminAuth = [authenticate, authorize(Role.ADMIN)];
adminRouter.get('/subscribers', adminAuth, newsletterController.getSubscribers);
adminRouter.post('/send', adminAuth, validate(sendNewsletterSchema), newsletterController.sendNewsletter);

module.exports = {
  publicRouter,
  adminRouter,
};
