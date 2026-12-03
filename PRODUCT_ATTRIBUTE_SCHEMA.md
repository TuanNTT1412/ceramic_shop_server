# Schema thuộc tính sản phẩm

Migration `20261203090000_add_product_attributes_and_outbox` bổ sung đúng năm bảng vào schema `public`. Catalog, giá, tồn kho, kích thước, GLB, ảnh, mã AI và điều kiện đổi trả tiếp tục dùng các bảng hiện có. Product và ProductVariant chỉ có thêm quan hệ ngược trong Prisma.

| Bảng | Định danh và ràng buộc |
| --- | --- |
| `AttributeType` | PK `id`, unique `code`. `scope`, `cardinality` và `isRequired` do lập trình viên quản lý. |
| `AttributeValue` | PK `id`, unique `(attributeTypeId, code)`, mảng alias, trạng thái sử dụng và mapping KG tùy chọn. FK ghép kiểm tra nhóm, scope và cardinality. CHECK yêu cầu cặp mapping cùng trống hoặc cùng có giá trị. |
| `ProductAttributeAssignment` | PK `(productId, attributeValueId)`, scope PRODUCT, FK ghép tới value. Index phục vụ tìm theo chủ sở hữu, nhóm và value. |
| `VariantAttributeAssignment` | PK `(variantId, attributeValueId)`, scope VARIANT, cùng cách kiểm tra và đánh index như cấp Product. |
| `OutboxEvent` | PK `id`, unique `(aggregateType, aggregateId, aggregateVersion)`. CHECK kiểm tra cặp loại aggregate/sự kiện, version dương và số lần thử không âm. Index tìm sự kiện đến hạn hoặc lease hết hạn. |

Partial unique index giữ tối đa một value mỗi chủ sở hữu và nhóm SINGLE. Giá trị MULTIPLE có thể gắn nhiều lần với các ID khác nhau. FK dùng Restrict với nhóm và giá trị đang được tham chiếu, và Cascade khi Product hoặc Variant bị xóa. Khi value bị vô hiệu hóa, các liên kết cũ vẫn được giữ. Service quản lý thuộc tính sau này cần khóa và kiểm tra `isActive` khi thêm liên kết mới, đồng bộ với luồng vô hiệu hóa. Phiên này cung cấp schema và seed từ vựng.

## Bộ giá trị khởi tạo

Tất cả 11 nhóm có `isRequired=false`. Danh sách chính xác, mã ổn định và alias nằm trong `prisma/attribute-catalog.js`.

| Nhóm | Cấp | Cardinality | Giá trị khởi tạo |
| --- | --- | --- | --- |
| STYLE · Phong cách | PRODUCT | MULTIPLE | Hiện đại, Tối giản, Cổ điển, Indochine |
| USAGE · Công dụng | PRODUCT | MULTIPLE | Trang trí, Cắm hoa, Uống trà, Ăn uống |
| SPACE · Không gian | PRODUCT | MULTIPLE | Phòng khách, Phòng ăn, Bàn làm việc |
| OCCASION · Mục đích mua | PRODUCT | MULTIPLE | Tân gia, Sinh nhật, Sử dụng hằng ngày |
| TECHNIQUE · Kỹ thuật chế tác | PRODUCT | MULTIPLE | Tạo hình bằng tay, Tạo hình trên bàn xoay |
| CERAMIC_TYPE · Loại gốm | VARIANT | SINGLE | Sứ, Sứ xương, Stoneware, Earthenware |
| MATERIAL · Chất liệu | VARIANT | MULTIPLE | Tro xương, Đất chịu lửa, Đất stoneware |
| GLAZE · Loại men | VARIANT | MULTIPLE | Men rạn, Men ngọc, Men trắng, Men nâu, Men hỏa biến, Men lam |
| COLOR · Màu sắc | VARIANT | MULTIPLE | Trắng, Đen, Đỏ, Vàng, Xanh lá cây, Xanh nước biển, Nâu |
| FINISH · Bề mặt | VARIANT | MULTIPLE | Bóng, Mờ |
| SHAPE · Hình dáng | VARIANT | SINGLE | Tròn, Trụ, Dáng vò, Dáng thuôn |

28 trong 42 giá trị tham chiếu `entityId` của Domain KG `kg-v1-3316b40e76112304ccd0`. Mapping được đối chiếu với manifest, ontology và danh mục thực thể. Ví dụ `CERAMIC_TYPE/PORCELAIN` trỏ tới `CeramicType:porcelain`, còn `GLAZE/MEN_LAM` giữ mapping trống. Alias «sành» chưa được nhập vào Stoneware. Các giá trị là từ vựng catalog. Mỗi phép gán cho sản phẩm cần thông tin xác nhận riêng của cửa hàng.

Seed riêng dùng insert bỏ qua các code đã tồn tại. Lượt chạy lại giữ nguyên tên, alias, mapping và trạng thái của value hiện có. Seed cũng kiểm tra định nghĩa của nhóm đã seed trước đó và rollback nếu có sai khác. Bảng assignment và dữ liệu sản phẩm nằm ngoài phạm vi seed.

## Phiên bản Outbox

Khi tích hợp đường ghi sau này, transaction cập nhật aggregate phải gọi `public.allocate_outbox_version(aggregateType, aggregateId)` rồi ghi event trong cùng transaction. Gọi allocator trước khi cập nhật aggregate để các producer tuân theo cùng thứ tự khóa. Hàm dùng khóa advisory cấp transaction theo cặp aggregate và cấp số từ sequence BIGINT toàn cục, `CACHE 1 NO CYCLE`. Hai transaction cùng aggregate được serialize. PostgreSQL unique index là ràng buộc cuối.

Version tăng theo mỗi aggregate và có thể có khoảng trống do event của aggregate khác hoặc rollback. Producer dùng allocator để sequence tiếp tục tăng ngay cả sau khi lưu trữ event đã xử lý. Backup hoặc khôi phục DB cần bảo toàn sequence. Nếu khôi phục snapshot cũ trong khi Neo4j vẫn giữ version mới hơn, đối soát dữ liệu và sequence trước khi khởi động Worker. Worker sử dụng status, attempts, nextAttemptAt, leaseUntil và lockToken để claim, retry và xác nhận quyền xử lý.

## Migration, seed và kiểm thử

Trong thư mục backend, thiết lập `DATABASE_URL` tới PostgreSQL phát triển cô lập. Script kiểm thử yêu cầu database loopback có tên kết thúc bằng `_test`.

~~~powershell
npx prisma validate
npx prisma generate
npx prisma migrate deploy
node prisma/seed-attributes.js
node --test scripts/test-product-attributes.js
~~~

`prisma/seed.js` là seed tài khoản hiện hữu. Lệnh seed thuộc tính dùng script riêng ở trên. Ở các môi trường khác, xác nhận database đích trước khi chạy migrate hoặc seed.
