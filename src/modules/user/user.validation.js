const { z } = require('zod');
const { vietnamesePhoneSchema } = require('../../utils/phone.util');

const updateUserSchema = z.object({
    name: z.string().min(3, 'Tên người dùng phải có ít nhất 3 ký tự').optional(),
    avatar: z.string().optional()
});

const changePasswordSchema = z.object({
    currentPassword: z.string().min(1, 'Vui lòng nhập mật khẩu hiện tại'),
});

const createUserAddressSchema = z.object({
    receiverName: z.string().min(2, 'Tên người nhận phải có ít nhất 2 ký tự'),
    receiverPhone: vietnamesePhoneSchema,
    addressDetail: z.string().min(5, 'Địa chỉ chi tiết phải có ít nhất 5 ký tự'),
    isDefault: z.boolean().optional()
});

const updateUserAddressSchema = z.object({
    receiverName: z.string().min(2, 'Tên người nhận phải có ít nhất 2 ký tự').optional(),
    receiverPhone: vietnamesePhoneSchema.optional(),
    addressDetail: z.string().min(5, 'Địa chỉ chi tiết phải có ít nhất 5 ký tự').optional(),
    isDefault: z.boolean().optional()
});

// ==========================================
// DÀNH CHO ADMIN
// ==========================================
const updateUserStatusSchema = z.object({
    isActive: z.boolean({ required_error: 'Trạng thái isActive là bắt buộc' }),
});


module.exports = {
    updateUserSchema,
    changePasswordSchema,
    createUserAddressSchema,
    updateUserAddressSchema,
    updateUserStatusSchema,
};