const { z } = require('zod');

const reference = z.string().regex(/^[A-Za-z0-9]{1,100}$/);
const amount = z.string().regex(/^\d{1,12}$/);
const code = z.string().regex(/^\d{2}$/);
const merchant = z.string().regex(/^[A-Za-z0-9]{1,32}$/);
const signature = z.string().regex(/^[a-f\d]{128}$/i);
const gatewayTransaction = z.string().regex(/^\d{1,15}$/);
const bank = z.string().regex(/^[A-Za-z0-9]{1,20}$/);
const payDate = z.string().regex(/^\d{14}$/);

const checkoutSchema = z.object({ orderId: z.string().uuid('ID đơn hàng không hợp lệ') }).strict();
const referenceSchema = z.object({ reference }).strict();

// Preserve all signed VNPay parameters and reject duplicate keys and nested values.
const callbackSchema = z.record(z.string().regex(/^vnp_[A-Za-z0-9]+$/), z.string().max(1024)).and(z.object({
  vnp_TmnCode: merchant, vnp_TxnRef: reference, vnp_Amount: amount,
  vnp_ResponseCode: code, vnp_TransactionStatus: code, vnp_SecureHash: signature,
  vnp_TransactionNo: gatewayTransaction.optional(),
  vnp_BankCode: bank.or(z.literal('')).optional(),
  vnp_PayDate: payDate.or(z.literal('')).optional(),
}));

module.exports = { checkoutSchema, referenceSchema, callbackSchema };
