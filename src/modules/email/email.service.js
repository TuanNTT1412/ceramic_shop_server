const RESEND_URL = 'https://api.resend.com/emails';

const errorDetails = new Map([
  ['validation_error', 'Kiểm tra địa chỉ gửi, địa chỉ nhận và nội dung email.'],
  ['missing_api_key', 'Kiểm tra biến RESEND_API_KEY.'],
  ['invalid_api_key', 'Kiểm tra biến RESEND_API_KEY.'],
  ['restricted_api_key', 'Kiểm tra quyền gửi của API key.'],
  ['rate_limit_exceeded', 'Đã vượt giới hạn tốc độ gửi.'],
  ['daily_quota_exceeded', 'Đã vượt hạn mức gửi trong ngày.'],
  ['monthly_quota_exceeded', 'Đã vượt hạn mức gửi trong tháng.'],
]);

async function sendEmail({ to, subject, text, html }) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey) throw new Error('Thiếu biến RESEND_API_KEY.');
  if (!from) throw new Error('Thiếu biến EMAIL_FROM.');

  const payload = { from, to, subject };
  if (text !== undefined) payload.text = text;
  if (html !== undefined) payload.html = html;

  let response;
  try {
    response = await fetch(RESEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
  } catch (error) {
    if (error.name === 'TimeoutError') {
      throw new Error('Hết thời gian chờ Resend. Hãy kiểm tra trạng thái trước khi gửi lại.');
    }
    throw new Error('Không kết nối được tới Resend.');
  }

  const result = await response.json().catch(() => null);
  if (!response.ok) {
    // Use fixed descriptions so provider payloads cannot expose credentials in logs.
    const detail = errorDetails.get(result?.name);
    const hint = response.status === 403
      ? 'Kiểm tra quyền gửi, tên miền người gửi và giới hạn địa chỉ nhận khi gửi thử.'
      : 'Kiểm tra lỗi trong Resend Dashboard.';
    const reason = detail ? `${result.name}: ${detail} ${response.status === 403 ? hint : ''}`.trim() : hint;
    throw new Error(`Resend từ chối yêu cầu (HTTP ${response.status}). ${reason}`);
  }

  if (typeof result?.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.id)) {
    throw new Error('Resend không trả về mã email hợp lệ. Hãy kiểm tra trạng thái trước khi gửi lại.');
  }
  return { id: result.id };
}

module.exports = { sendEmail };
