const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const userController = require('./user.controller');
const validate = require('../../middlewares/validate.middleware');
const {
    updateUserSchema,
    changePasswordSchema,
    createUserAddressSchema,
    updateUserAddressSchema,
    updateUserStatusSchema,
} = require('./user.validation');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const { Role } = require('@prisma/client');

router.use(authenticate);

// ==========================================
// NHÓM 1: DÀNH CHO ADMIN
// ==========================================
const adminAuth = [authorize(Role.ADMIN)];

router.get('/admin', adminAuth, userController.getUsersForAdmin);
router.patch('/admin/:id/status', adminAuth, validate(updateUserStatusSchema), userController.updateUserStatus);

// ==========================================
// NHÓM 2: DÀNH CHO CUSTOMER (HỒ SƠ CÁ NHÂN)
// ==========================================
router.get('/profile', userController.getProfileUser);
router.put('/profile', validate(updateUserSchema), userController.updateProfileUser);
const passwordChangeLimit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    message: { success: false, message: 'Quá nhiều yêu cầu đổi mật khẩu. Vui lòng thử lại sau.' },
});
router.put('/change-password', passwordChangeLimit, validate(changePasswordSchema), userController.changePasswordUser);
router.get('/addresses', userController.getUserAddresses);
router.post('/addresses', validate(createUserAddressSchema), userController.createUserAddress);
router.put('/addresses/:id', validate(updateUserAddressSchema), userController.updateUserAddress);
router.delete('/addresses/:id', userController.deleteUserAddress);
router.patch('/addresses/:id/default', userController.setDefaultUserAddress);

module.exports = router;
