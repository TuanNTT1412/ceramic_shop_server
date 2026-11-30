const router = require('express').Router()
const rateLimit = require('express-rate-limit')
const authController = require('./auth.controller')
const validate = require('../../middlewares/validate.middleware')
const { registerSchema, loginSchema, emailSchema, verifySchema, actionTokenSchema, passwordActionSchema } = require('./auth.validation')
const { VERIFY_EMAIL, RESET_PASSWORD, CHANGE_PASSWORD } = require('./account-action.service')

const authAttempts = rateLimit({
  windowMs: 15 * 60_000,
  limit: 30,
  message: { success: false, message: 'Quá nhiều yêu cầu. Vui lòng thử lại sau.' },
})
const emailRequests = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  message: { success: false, message: 'Quá nhiều yêu cầu gửi email. Vui lòng thử lại sau.' },
})
const linkChecks = rateLimit({
  windowMs: 15 * 60_000,
  limit: 30,
  message: { success: false, message: 'Quá nhiều lần kiểm tra liên kết. Vui lòng thử lại sau.' },
})

router.post('/register', emailRequests, validate(registerSchema), authController.register)
router.post('/login', authAttempts, validate(loginSchema), authController.login)
router.post('/refresh', authController.refresh)
router.post('/logout', authController.logout)
router.post('/resend-verification', emailRequests, validate(emailSchema), authController.requestLink(VERIFY_EMAIL))
router.post('/forgot-password', emailRequests, validate(emailSchema), authController.requestLink(RESET_PASSWORD))
router.post('/verify-email', authAttempts, validate(verifySchema), authController.confirmLink(VERIFY_EMAIL))
router.post('/verify-email/check', linkChecks, validate(actionTokenSchema), authController.checkLink(VERIFY_EMAIL))
router.post('/reset-password/check', linkChecks, validate(actionTokenSchema), authController.checkLink(RESET_PASSWORD))
router.post('/confirm-password-change/check', linkChecks, validate(actionTokenSchema), authController.checkLink(CHANGE_PASSWORD))
router.post('/reset-password', authAttempts, validate(passwordActionSchema), authController.confirmLink(RESET_PASSWORD))
router.post('/confirm-password-change', authAttempts, validate(passwordActionSchema), authController.confirmLink(CHANGE_PASSWORD))

module.exports = router
