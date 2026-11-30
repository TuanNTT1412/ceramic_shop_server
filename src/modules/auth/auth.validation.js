const { z } = require('zod')

const emailAddress = z.string().trim().max(254).email('Email không hợp lệ')
const newPassword = z.string().min(6, 'Mật khẩu ít nhất 6 ký tự')
  .refine(value => Buffer.byteLength(value, 'utf8') <= 72, 'Mật khẩu tối đa 72 byte')
const existingPassword = z.string().min(1, 'Vui lòng nhập mật khẩu').max(1024)
const actionToken = z.string().regex(/^[a-f0-9]{64}$/, 'Liên kết không hợp lệ')

const registerSchema = z.object({
  name: z.string().min(3, 'Tên ít nhất 3 ký tự'),
  email: emailAddress,
  password: newPassword
})

const loginSchema = z.object({
  email: emailAddress,
  password: existingPassword
})

const emailSchema = z.object({ email: emailAddress })
const verifySchema = z.object({ token: actionToken, password: existingPassword })
const actionTokenSchema = z.object({ token: actionToken })
const passwordActionSchema = actionTokenSchema.extend({ password: newPassword })

module.exports = { registerSchema, loginSchema, emailSchema, verifySchema, actionTokenSchema, passwordActionSchema }
