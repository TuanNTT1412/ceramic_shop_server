const { z } = require('zod');

const subscribeSchema = z.object({
  email: z
    .string({ required_error: 'Vui lòng nhập địa chỉ email' })
    .trim()
    .max(254, 'Địa chỉ email tối đa 254 ký tự')
    .email('Địa chỉ email không hợp lệ')
    .transform((value) => value.toLowerCase()),
});

const sendNewsletterSchema = z.object({
  subscriberIds: z
    .array(z.string().uuid('ID người nhận không hợp lệ'))
    .min(1, 'Vui lòng chọn ít nhất 1 người nhận'),
  productIds: z
    .array(z.string().uuid('ID sản phẩm không hợp lệ'))
    .min(1, 'Vui lòng chọn ít nhất 1 sản phẩm'),
  subject: z
    .string({ required_error: 'Vui lòng nhập tiêu đề email' })
    .trim()
    .min(1, 'Vui lòng nhập tiêu đề email')
    .max(200, 'Tiêu đề email tối đa 200 ký tự'),
  message: z
    .string()
    .trim()
    .max(2000, 'Lời nhắn tối đa 2000 ký tự')
    .optional(),
});

module.exports = {
  subscribeSchema,
  sendNewsletterSchema,
};
