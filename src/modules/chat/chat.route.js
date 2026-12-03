const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { authenticate } = require('../../middlewares/auth.middleware');
const validate = require('../../middlewares/validate.middleware');
const controller = require('./chat.controller');
const schemas = require('./chat.validation');

const router = express.Router();
const sendLimiter = rateLimit({
  windowMs: 60_000, limit: 10, keyGenerator: req => req.user.userId,
  standardHeaders: 'draft-8', legacyHeaders: false,
  message: { success: false, code: 'CHAT_RATE_LIMIT', message: 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau.' },
});

router.use(authenticate);
router.get('/models', controller.models);
router.get('/conversations', controller.list);
router.post('/conversations', validate(schemas.create), controller.create);
router.get('/conversations/:id', controller.get);
router.patch('/conversations/:id', validate(schemas.patch), controller.patch);
router.delete('/conversations/:id', controller.remove);
router.get('/conversations/:id/messages', controller.messages);
router.post('/conversations/:id/messages', sendLimiter, validate(schemas.turn), controller.send);

module.exports = router;
