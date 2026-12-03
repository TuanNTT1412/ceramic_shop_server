# Hợp đồng API thuộc tính sản phẩm

Base URL là `/api/v1`. Các endpoint cũng có trên `/api`. Luồng quản trị dùng `Authorization: Bearer <accessToken>`. Mọi response thành công dùng `{ "success": true, "data": ... }`. Khi phát hành backend này, áp dụng migration `20261203090000_add_product_attributes_and_outbox` và chạy `node prisma/seed-attributes.js` trên branch đã xác nhận trước khi chuyển lưu lượng.

## Endpoint

| Method và path | Quyền | Query | Dạng `data` |
| --- | --- | --- | --- |
| `GET /attributes/types` | ADMIN, STAFF | `scope` PRODUCT hoặc VARIANT, `includeInactive` true/false, mặc định false | Mảng nhóm với `values`. |
| `GET /attributes/values` | ADMIN, STAFF | `scope`, `typeCode`, `includeInactive` như trên | Mảng value. Lọc nhóm chưa tồn tại trả mảng rỗng. |
| `POST /attributes/values` | ADMIN | — | Value mới, HTTP 201. |
| `PATCH /attributes/values/:id` | ADMIN | — | Value đã cập nhật. |
| `GET /products/admin` | ADMIN, STAFF | `search`, `categoryId`, `isActive`, `page`, `limit` | Đối tượng phân trang cũ. Mỗi Product và Variant có thêm `attributes`, gồm các liên kết đang giữ value đã ngừng dùng. |
| `GET /products/:id` | Công khai | — | Chi tiết Product đang bán, gồm Variant và thuộc tính khả dụng ở cả hai cấp. |
| `GET /products/variants/:variantId` | Công khai | — | Variant có Product đang bán, ảnh theo thứ tự và thuộc tính khả dụng. |
| `POST /products` | ADMIN, STAFF | — | Product, thuộc tính Product và Variant đầu có ảnh và thuộc tính, HTTP 201. |
| `PATCH /products/:id` | ADMIN, STAFF | — | Product cập nhật, Category, Variant, ảnh và thuộc tính. Dùng `isActive:false` để ẩn. |
| `POST /products/:id/variants` | ADMIN, STAFF | — | Variant mới, ảnh và thuộc tính, HTTP 201. |
| `PATCH /products/variants/:variantId` | ADMIN, STAFF | — | Variant cập nhật, ảnh và thuộc tính. |

Các endpoint danh sách Attribute dùng GET. Type do lập trình viên quản lý; router chỉ khai báo GET cho Type. AttributeValue dùng PATCH `isActive` để ngừng sử dụng hoặc kích hoạt lại. API từ chối các trường ngoài DTO khi ghi Value. Danh sách công khai `GET /products` và các endpoint ảnh giữ response hiện hành.

## Đọc nhóm và giá trị

Ví dụ `GET /api/v1/attributes/types?scope=PRODUCT` hoặc `GET /api/v1/attributes/types?scope=VARIANT`. Mỗi lần tải, dùng `code` của nhóm làm khóa form và `id` của value làm giá trị gửi lên. Ví dụ trích một nhóm từ response cho cấp VARIANT, với UUID minh họa.

~~~json
{
  "success": true,
  "data": [
    {
      "id": "6d9b8e3f-aa52-40c1-820a-b773463ec902",
      "code": "COLOR",
      "displayName": "Màu sắc",
      "scope": "VARIANT",
      "cardinality": "MULTIPLE",
      "isRequired": false,
      "values": [
        {
          "id": "6f200578-c4d2-44ca-b492-d3622807ef0e",
          "attributeTypeId": "6d9b8e3f-aa52-40c1-820a-b773463ec902",
          "scope": "VARIANT",
          "cardinality": "MULTIPLE",
          "code": "WHITE",
          "displayName": "Trắng",
          "aliases": ["white"],
          "isActive": true,
          "domainEntityId": "Color:trang",
          "domainKgVersion": "kg-v1-3316b40e76112304ccd0",
          "createdAt": "2026-12-03T00:00:00.000Z",
          "updatedAt": "2026-12-03T00:00:00.000Z"
        }
      ]
    }
  ]
}
~~~

`GET /api/v1/attributes/values?typeCode=COLOR&includeInactive=true` trả trực tiếp mảng các đối tượng value như phần tử trong `values`. POST và PATCH Value trả một đối tượng cùng dạng, gồm cả `createdAt` và `updatedAt`. Hai trường KG của value do Admin thêm có giá trị `null`.

## Tạo Product cùng Variant đầu

`POST /api/v1/products`

~~~json
{
  "name": "Bình gốm",
  "description": "Bình trang trí",
  "categoryId": "78841dc3-aaa5-4b0a-a8c6-004aebfd8fd2",
  "isReturnable": false,
  "widthCm": 18,
  "heightCm": 30,
  "depthCm": 18,
  "attributes": [
    { "typeCode": "STYLE", "valueIds": ["695116be-91ec-4ddb-a4dc-1c44811c963f"] }
  ],
  "initialVariant": {
    "variantName": "Trắng",
    "price": 580000,
    "stockQuantity": 5,
    "initialImage": { "imageUrl": "https://example.invalid/sample.jpg", "isPrimary": true, "displayOrder": 0 },
    "attributes": [
      { "typeCode": "COLOR", "valueIds": ["6f200578-c4d2-44ca-b492-d3622807ef0e"] }
    ]
  }
}
~~~

`name`, `categoryId` và `initialVariant` vẫn bắt buộc. Variant đầu yêu cầu `variantName`, `price`, `stockQuantity`, `initialImage.imageUrl`. Tạo Variant độc lập qua `POST /products/:id/variants` gửi đối tượng tương tự `initialVariant` trực tiếp trong body, với ảnh tùy chọn và tồn mặc định 0. `glbUrl`, `aiProductCode`, kích thước, `description` và `isReturnable` tiếp tục theo DTO hiện tại.

Response `201` giữ các trường scalar Product và thêm `attributes`, `variants`. Trong mọi response Product hoặc Variant có thuộc tính, `attributes` luôn là mảng nhóm đã gắn. Mảng rỗng nghĩa là chưa có giá trị ở phạm vi đọc đó. Ví dụ response khi tạo theo hợp đồng cũ, gửi giá và ảnh nhưng bỏ hai trường `attributes`:

~~~json
{
  "success": true,
  "data": {
    "id": "f1006960-1481-442a-876e-4f05d9e93632",
    "categoryId": "78841dc3-aaa5-4b0a-a8c6-004aebfd8fd2",
    "name": "Bình gốm",
    "description": "Bình trang trí",
    "isActive": true,
    "isReturnable": false,
    "glbUrl": null,
    "aiProductCode": null,
    "widthCm": 18,
    "heightCm": 30,
    "depthCm": 18,
    "createdAt": "2026-12-03T00:00:00.000Z",
    "updatedAt": "2026-12-03T00:00:00.000Z",
    "attributes": [],
    "variants": [
      {
        "id": "2cd63d61-7104-4544-bcc0-056cf2073605",
        "productId": "f1006960-1481-442a-876e-4f05d9e93632",
        "variantName": "Trắng",
        "price": 580000,
        "stockQuantity": 5,
        "images": [
          {
            "id": "bc1088dc-27dd-4c67-99e7-3fd2fc294bc4",
            "variantId": "2cd63d61-7104-4544-bcc0-056cf2073605",
            "imageUrl": "https://example.invalid/sample.jpg",
            "isPrimary": true,
            "displayOrder": 0
          }
        ],
        "attributes": []
      }
    ]
  }
}
~~~

Khi gửi COLOR trong request, mảng thuộc tính của Variant chứa nhóm sau.

~~~json
{
  "typeCode": "COLOR",
  "displayName": "Màu sắc",
  "scope": "VARIANT",
  "cardinality": "MULTIPLE",
  "isRequired": false,
  "values": [
    {
      "id": "6f200578-c4d2-44ca-b492-d3622807ef0e",
      "attributeTypeId": "6d9b8e3f-aa52-40c1-820a-b773463ec902",
      "scope": "VARIANT",
      "cardinality": "MULTIPLE",
      "code": "WHITE",
      "displayName": "Trắng",
      "aliases": ["white"],
      "isActive": true,
      "domainEntityId": "Color:trang",
      "domainKgVersion": "kg-v1-3316b40e76112304ccd0",
      "createdAt": "2026-12-03T00:00:00.000Z",
      "updatedAt": "2026-12-03T00:00:00.000Z"
    }
  ]
}
~~~

## PATCH thuộc tính

`PATCH /api/v1/products/:id` hoặc `PATCH /api/v1/products/variants/:variantId` nhận các trường sửa hiện tại và `attributes` tùy chọn.

~~~json
{
  "attributes": [
    { "typeCode": "COLOR", "valueIds": ["6f200578-c4d2-44ca-b492-d3622807ef0e"] },
    { "typeCode": "FINISH", "valueIds": [] }
  ]
}
~~~

Ví dụ trên thay toàn bộ COLOR và bỏ FINISH trên Variant. Bỏ `attributes` hoặc gửi `attributes: []` giữ mọi nhóm. Nhóm vắng trong mảng được giữ nguyên. `valueIds: []` bỏ riêng nhóm được nêu nếu nhóm tùy chọn. Có thể gửi lại một value đã ngừng dùng nếu chính Product hoặc Variant đó đang giữ liên kết. Sau khi bỏ liên kết, phải kích hoạt value trước khi gắn lại. Mỗi nhóm chỉ gửi một lần và mỗi ID chỉ xuất hiện một lần trong nhóm.

## Quản lý AttributeValue

`POST /api/v1/attributes/values`

~~~json
{
  "typeCode": "COLOR",
  "code": "IVORY",
  "displayName": "Trắng ngà",
  "aliases": ["ivory"]
}
~~~

`PATCH /api/v1/attributes/values/:id`

~~~json
{
  "displayName": "Trắng ngà ấm",
  "aliases": ["warm ivory", "trắng ngà"],
  "isActive": false
}
~~~

`code` và `typeCode` dùng chữ in hoa, chữ số và gạch dưới, tối đa 64 ký tự, bắt đầu bằng chữ. `displayName` và mỗi alias tối đa 160 ký tự, tối đa 30 alias, so trùng alias không phân biệt hoa thường. PATCH chỉ nhận `displayName`, `aliases`, `isActive`. Alias khi gửi thay toàn bộ danh sách.

`GET /products/admin` giữ envelope phân trang `{page,limit,total,totalPages,products}` trong `data`. Mỗi phần tử `products` có `category: {id,name}`, `has3D` và `variants`. Với `GET /products/:id`, response chi tiết vẫn gồm `category`, GLB, mã AI, ba trường kích thước, `dimensions`, `webarUrl`, `has3D`, `reviewsCount`, `rating` và `soldCount`. Chi tiết Variant độc lập có cùng dữ liệu Variant như trong ví dụ tạo, gồm cả `productId`.

## Lỗi và đồng bộ

| HTTP | Cấu trúc và mã liên quan |
| --- | --- |
| 400 | Validation body trả `{success:false,message,errors:[{field,message}]}`. Validation nghiệp vụ trả `{success:false,message,code}`, với `ATTRIBUTE_QUERY_INVALID`, `ATTRIBUTE_TYPE_NOT_FOUND`, `ATTRIBUTE_VALUE_NOT_FOUND`, `ATTRIBUTE_SCOPE_MISMATCH`, `ATTRIBUTE_GROUP_MISMATCH`, `ATTRIBUTE_CARDINALITY` hoặc `ATTRIBUTE_REQUIRED`. |
| 401, 403 | `{success:false,message}` từ middleware xác thực/phân quyền. |
| 404 | Tài nguyên ngoài phạm vi hoặc không tồn tại. Quản lý value có thể trả `ATTRIBUTE_TYPE_NOT_FOUND` hoặc `ATTRIBUTE_VALUE_NOT_FOUND`. Route chưa được cung cấp dùng 404 mặc định của Express. |
| 409 | `ATTRIBUTE_VALUE_CODE_CONFLICT` nếu code đã có trong nhóm, hoặc `ATTRIBUTE_VALUE_INACTIVE` nếu cố gắn mới value đã ngừng dùng. |
| 500 | `{success:false,message:"Internal Server Error"}` khi transaction hoặc hệ thống lỗi. Client nên giữ form đang sửa để người dùng thử lại. |

Transaction ghi cả catalog, assignment và event `PRODUCT_CHANGED` khi có thay đổi cần chiếu. Sự kiện Product/Variant dùng Product cha và payload `{schemaVersion:1,productId}`. Sửa tên hoặc trạng thái AttributeValue tiếp tục phát các event Product theo điều kiện hiện hữu. Tạo AttributeValue và sửa tên, alias hoặc trạng thái còn phát một event dành cho bản ghi dùng chung, kể cả khi chưa gắn sản phẩm. Category phát event khi tạo, đổi tên hoặc xóa. Event dùng chung có khóa `catalog:<entity>:<id>` và payload `{schemaVersion:1,entity,entityId}`. Sửa riêng giá hoặc tồn kho, đổi mô tả Category và PATCH tương đương trạng thái cũ không phát event. Response HTTP thành công xác nhận PostgreSQL đã commit. Worker đồng bộ Neo4j độc lập sau đó.
