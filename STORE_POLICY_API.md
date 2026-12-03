# API quản lý chính sách cửa hàng

Tiền tố API là `/api/v1`. Phản hồi thành công dùng `{ "success": true, "data": ... }`. Danh sách trả mảng, chi tiết và thao tác ghi trả một đối tượng. Nội dung chính sách là Markdown. Frontend cần render Markdown mà không thực thi HTML nhúng.

| Quyền | Method và đường dẫn | Request |
| --- | --- | --- |
| Công khai | GET `/policies` | Danh sách đang công bố |
| Công khai | GET `/policies/:code` | Chi tiết đang công bố |
| ADMIN | GET `/admin/policies` | Danh sách gồm nội dung đã công bố và bản nháp |
| ADMIN | GET `/admin/policies/:code` | Chi tiết gồm nội dung đã công bố và bản nháp |
| ADMIN | POST `/admin/policies` | `{ code, title, draftContent }`. Trả HTTP 201 |
| ADMIN | PATCH `/admin/policies/:code/draft` | `{ draftContent }` |
| ADMIN | POST `/admin/policies/:code/publish` | Không cần body |
| ADMIN | POST `/admin/policies/:code/withdraw` | Không cần body |

Admin gửi `Authorization: Bearer <access_token>`. Mã chính sách viết hoa, dùng chữ cái ASCII, số và dấu gạch dưới. Tiêu đề tối đa 200 ký tự, bản nháp tối đa 50.000 ký tự và phải có nội dung khác khoảng trắng. Code và title chỉ nhập khi tạo.

API công khai chỉ trả `code`, `title`, `content`, `publishedAt`. Mã chưa công bố hoặc đã ngừng công bố trả 404. API Admin trả thêm `id`, `draftContent`, `isActive`, `createdAt`, `updatedAt`. Trường nội dung chưa có trả `null`. Ngày giờ dùng ISO 8601. Thiếu phiên đăng nhập trả 401, vai trò khác ADMIN trả 403, dữ liệu không hợp lệ trả 400, mã trùng trả 409. Các lỗi nghiệp vụ có `code` như `POLICY_NOT_FOUND`, `POLICY_CODE_CONFLICT` và `POLICY_CONTENT_INVALID`.

Admin nên hiển thị riêng hai cột nội dung công khai và bản nháp, đồng thời nạp đối tượng server trả về sau mỗi thao tác. Công bố ưu tiên bản nháp, chuyển sang nội dung công khai và xóa bản nháp. Khi chưa có bản nháp, có thể công bố lại nội dung đã lưu. Ngừng công bố giữ cả hai nội dung và ngày công bố gần nhất. Nếu lưu bản nháp giống nội dung đang công bố rồi bấm công bố, hệ thống dọn bản nháp và giữ ngày công bố cũ.

## Bản duyệt nội bộ và nội dung đầy đủ

| Mã | Trạng thái khởi tạo | Nội dung |
| --- | --- | --- |
| CS01 `SHIPPING` | Công bố | [Bản công bố](prisma/policies/SHIPPING.md) · [Bản nháp đầy đủ](prisma/policies/SHIPPING.draft.md) |
| CS02 `PAYMENT` | Công bố | [Bản công bố COD và tại quầy](prisma/policies/PAYMENT.md) · [Bản nháp đầy đủ](prisma/policies/PAYMENT.draft.md) |
| CS03 `RETURN_REFUND` | Chưa công bố | [Bản nháp đầy đủ](prisma/policies/RETURN_REFUND.draft.md) |
| CS04 `ORDER_CANCELLATION` | Công bố | [Bản công bố](prisma/policies/ORDER_CANCELLATION.md) |

- CS01 giữ lịch thứ Hai đến thứ Bảy trong bản nháp. Địa chỉ chưa được cung cấp, nên khách liên hệ để xác nhận điểm nhận. Mốc 48 giờ chỉ khuyến nghị báo sớm.
- CS02 chỉ công bố VNPay sau khi bật cổng thật và chỉ công bố chuyển khoản trực tiếp khi có quy trình tương ứng. CS04 mô tả hết hạn có điều kiện với đơn đã chọn VNPay.
- CS03 giữ các điều khoản dự kiến để duyệt. Backend hiện chưa áp dụng thống nhất thời hạn 7 ngày khi tạo phiếu, chưa có luồng thu hồi hoặc đổi sản phẩm và chưa xác nhận khoản hoàn đã được chuyển. Các mốc 1–2 và 3–5 ngày, cách chuyển tiền, phí giao nhận và bảo hành cần được duyệt trước khi công bố.

## Migration, seed và Outbox

Migration `20261203100000_add_store_policy` thêm một bảng `StorePolicy`, unique trên code và constraint ngăn công bố nội dung rỗng. `npm run seed:policies` thêm các mã còn thiếu và giữ nguyên bản ghi đã có. Bản nháp của chính sách đang công bố luôn chứa toàn bộ nội dung dự kiến thay thế.

`publish()` và `withdrawPolicy()` khóa bản ghi và dùng allocator hiện hữu, ghi event cùng transaction. Tín hiệu thay đổi chính sách dùng enum sẵn có `STORE_POLICY / STORE_POLICY_PUBLISHED` hoặc `STORE_POLICY / STORE_POLICY_WITHDRAWN`, aggregate ID là ID chính sách, payload `{ schemaVersion: 1, policyId, code }`. Tạo hoặc lưu bản nháp và thao tác không đổi nội dung hoặc trạng thái công khai không tạo event. Product Worker chỉ claim event PRODUCT. Event chính sách chờ consumer Vector Index ở giai đoạn tiếp theo.
