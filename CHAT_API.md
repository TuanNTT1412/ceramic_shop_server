# API chatbot Gốm sứ Hữu Nhật

Node.js công bố các route dưới `/api/v1/chat`. Mọi route yêu cầu `Authorization: Bearer <accessToken>` từ luồng đăng nhập website. Backend lấy user từ JWT và kiểm tra quyền sở hữu. Các cuộc hội thoại của người khác trả 404, kể cả khi người gọi có vai trò ADMIN. State được lưu và nạp phía server.

## Endpoint

| Method | Đường dẫn tương đối | Đầu vào | Phản hồi |
| --- | --- | --- | --- |
| GET | `/models` | — | 200, mảng `{id,name,enabled,provider,default}` |
| POST | `/conversations` | `{title?,selectedModel?}` | 201, Conversation |
| GET | `/conversations` | Query `limit?`, `cursor?` | 200, `{conversations,nextCursor}` |
| GET | `/conversations/:id` | — | 200, Conversation |
| PATCH | `/conversations/:id` | `{title?,selectedModel?}`, ít nhất một trường | 200, Conversation |
| DELETE | `/conversations/:id` | — | 204, xóa kèm tin nhắn |
| GET | `/conversations/:id/messages` | Query `limit?`, `before?` | 200, `{messages,nextBefore}` |
| POST | `/conversations/:id/messages` | `{question,requestId}` | 201, `{userMessage,assistantMessage,replayed:false}` hoặc 200 khi phát lại kết quả |

Phản hồi thành công có body dùng `{success:true,data:...}`. Mặc định tiêu đề là “Cuộc trò chuyện mới”. Câu đầu tạo tiêu đề tối đa 60 ký tự nếu người dùng chưa đổi tên. Tiêu đề tự đặt có 1–120 ký tự. `selectedModel` phải có trong danh sách model trả từ API. `question` có 1–1.500 ký tự sau khi bỏ khoảng trắng hai đầu. `requestId` là UUID do client tạo cho mỗi lượt (ví dụ `crypto.randomUUID()`).

Danh sách hội thoại sắp theo `updatedAt` giảm dần và ID giảm dần khi trùng thời điểm. Dùng `nextCursor` làm `cursor`. Lịch sử lấy trang mới nhất trước, mỗi trang trả Message theo `sequence` tăng dần. Dùng `nextBefore` làm `before` để đọc các tin cũ hơn. `limit` mặc định 30, tối đa 100. Các cursor trả `null` ở cuối danh sách.

## Schema dữ liệu

- **Conversation** gồm `id`, `title`, `selectedModel`, `createdAt`, `updatedAt`. Đổi model bằng PATCH chỉ áp dụng cho lượt mới. Backend giữ nguyên state và tin nhắn trước đó.
- **Message** gồm `id`, `conversationId`, `sequence`, `requestId`, `role`, `content`, `requestedModel`, `usedModel`, `resultStatus`, `citations`, `products`, `clarification`, `warnings` và `createdAt`. Role là `USER` hoặc `ASSISTANT`. Các trường kết quả chưa có là `null`. `usedModel=null` có thể là phản hồi do quy tắc xử lý, ví dụ lời chào. Ngày giờ ở dạng ISO 8601.
- **Citation** có `id` và `type`. Loại `knowledge` có `sourceId`, `title`, `chunkId`, `heading`, `locator` và `url` nếu có. Locator chứa thông tin truy vết như trang PDF hoặc vị trí nguồn. Loại `policy` có `policyCode`, `publishedAt`, `title`, `chunkId`, `url` theo `/policies/:code` và locator nếu có. Loại `product` có `source`, `productId`, `variantId`, `title` và `url` theo `/products/:id`.
- **Product Card** có `productId`, `variantId`, `productName`, `variantName`, `description`, `categoryId`, `category`, `price`, `currency` (`VND`), `stockQuantity`, `inStock`, `attributes` (`{type,code,name,scope}`), `imageUrl`, `url`, `widthCm`, `heightCm` và `depthCm`. Ảnh, mô tả và kích thước có thể là `null`. Giá, tồn kho và dẫn chứng trong lịch sử là snapshot của lượt trả lời. Lượt sau truy xuất lại dữ liệu hiện hành.

## Lỗi và gửi lại

Lỗi có dạng `{success:false,message,code?}`. Lỗi validate body có thể có thêm `errors`. Với lỗi mạng, 502, 503 hoặc 504, giữ nguyên `requestId` và `question` để gửi lại. Tin USER được lưu trước khi gọi Python. Nếu lượt đã hoàn tất, cùng ID và câu hỏi trả lại đúng cặp tin nhắn với `replayed:true`. Nếu người dùng đã gửi lượt mới sau một lượt thất bại, sử dụng ID mới để hỏi lại. Timeout mỗi lần ở frontend cần lớn hơn timeout Backend, mặc định 115 giây.

| HTTP | Trường hợp |
| --- | --- |
| 400 | Body, ID, query hoặc model sai |
| 401 | Thiếu JWT hoặc token không còn hiệu lực |
| 404 | Hội thoại không tồn tại hoặc thuộc user khác |
| 409 | `CHAT_TURN_IN_PROGRESS`, `CHAT_TURN_EXPIRED`, `CHAT_REQUEST_ID_CONFLICT`, `CHAT_RETRY_SUPERSEDED` |
| 429 | `CHAT_RATE_LIMIT`, vượt 10 lượt gửi/phút theo user trong một tiến trình Backend |
| 502 | `CHATBOT_GENERATION_FAILED`, `CHATBOT_UNAVAILABLE` hoặc `CHATBOT_INVALID_RESPONSE` |
| 503 | Chatbot đang bận, thiếu cấu hình hoặc provider/model bị giới hạn |
| 504 | `CHATBOT_TIMEOUT` |

## Vận hành

Python cung cấp `/internal/health`, `/internal/models` và `/internal/chat` bằng FastAPI. Cả ba dùng `X-Chatbot-Secret` nội bộ. Frontend chỉ gọi Node.js. Node dành lượt xử lý trong một transaction ngắn, gọi Python bên ngoài transaction, sau đó lưu ASSISTANT và state cùng transaction. Khi gọi thất bại, lượt giữ tin USER và state đã thành công gần nhất. `requestId` cùng số thứ tự giúp tránh trùng và giữ thứ tự khi các lượt có cùng timestamp.

~~~powershell
# Từ ceramic_shop_chatbot, chạy Neo4j hiện có nếu chưa mở
& .\.venv\kg-runtime\start-cdkg-neo4j.ps1
# Terminal khác, từ ceramic_shop_chatbot
.\.venv-embedding\Scripts\python.exe -m app.api
# Terminal khác, từ ceramic_shop_server
npm start
# Khi cần chạy Outbox Worker, từ ceramic_shop_chatbot
$env:OUTBOX_WORKER_ENABLED = 'true'
.\.venv-embedding\Scripts\python.exe -m pipelines.product_graph.worker --scope all
~~~

FastAPI dùng `requirements-embedding.txt` và cấu hình từ `.env`. `CHATBOT_INTERNAL_SECRET` phải giống trong hai project. Provider mặc định là Groq với `openai/gpt-oss-120b`. Chỉ đặt `GROQ_API_KEY` phía Python. `GET /chat/models` liệt kê model generation của provider đang hoạt động. Khi đổi provider, mở hội thoại cũ và chọn một model đang khả dụng bằng PATCH. Lịch sử và state hội thoại được giữ nguyên.

`CHAT_INVALID_MODEL` (400) yêu cầu chọn model khả dụng trước khi gửi. Lỗi AI gồm `CHATBOT_NOT_CONFIGURED`, `CHATBOT_PROVIDER_AUTH_FAILED`, `CHATBOT_RATE_LIMITED`, `CHATBOT_MODEL_UNAVAILABLE` (503), `CHATBOT_TIMEOUT` (504) và `CHATBOT_UNAVAILABLE` hoặc `CHATBOT_GENERATION_FAILED` (502).
Lỗi giới hạn token trả `CHATBOT_INPUT_TOO_LARGE` (400) hoặc `CHATBOT_OUTPUT_TRUNCATED` (422). HTTP 503 từ Groq trả `CHATBOT_BUSY`.
