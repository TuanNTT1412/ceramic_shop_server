const { z } = require('zod');

/**
 * Chuẩn hóa và kiểm tra số điện thoại di động Việt Nam.
 * Chấp nhận dấu chấm, khoảng trắng, dấu gạch ngang, tiền tố +84 hoặc 84.
 * Trả về chuỗi 10 chữ số bắt đầu bằng 0 khi hợp lệ.
 */
function normalizeAndValidatePhone(raw) {
  if (typeof raw !== 'string') {
    return { valid: false, error: 'Số điện thoại không hợp lệ' };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: 'Vui lòng nhập số điện thoại người nhận' };
  }

  if (!/^\+?[\d.\s-]+$/.test(trimmed)) {
    return {
      valid: false,
      error: 'Số điện thoại chỉ được chứa chữ số (có thể ngăn cách bằng dấu chấm, khoảng trắng hoặc dấu gạch ngang)',
    };
  }

  let digits;
  if (trimmed.startsWith('+')) {
    const afterPlus = trimmed.slice(1).replace(/[.\s-]/g, '');
    if (!afterPlus.startsWith('84')) {
      return {
        valid: false,
        error: 'Số điện thoại có dấu + phải bắt đầu bằng +84 hoặc dùng đầu số 03, 05, 07, 08, 09',
      };
    }
    digits = '0' + afterPlus.slice(2);
  } else {
    digits = trimmed.replace(/[.\s-]/g, '');
    if (digits.startsWith('84')) {
      digits = '0' + digits.slice(2);
    }
  }

  if (digits.length < 10) {
    return {
      valid: false,
      error: 'Số điện thoại còn thiếu chữ số (cần đủ 10 chữ số, ví dụ: 0911.111.111)',
    };
  }

  if (digits.length > 10) {
    return {
      valid: false,
      error: 'Số điện thoại vượt quá 10 chữ số (ví dụ: 0911.111.111)',
    };
  }

  if (!/^0[35789]\d{8}$/.test(digits)) {
    return {
      valid: false,
      error: 'Số điện thoại phải bắt đầu bằng đầu số di động hợp lệ (03, 05, 07, 08, 09)',
    };
  }

  return { valid: true, phone: digits };
}

const vietnamesePhoneSchema = z
  .string({
    required_error: 'Vui lòng nhập số điện thoại người nhận',
    invalid_type_error: 'Số điện thoại không hợp lệ',
  })
  .transform((val, ctx) => {
    const result = normalizeAndValidatePhone(val);
    if (!result.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: result.error,
      });
      return z.NEVER;
    }
    return result.phone;
  });

module.exports = {
  normalizeAndValidatePhone,
  vietnamesePhoneSchema,
};
