# Thiết kế: chạy PharmaSoft thật trên Oracle 23ai (demo ở máy)

Ngày: 29/11/2026 · Trạng thái: chờ duyệt

## 1. Mục đích

SRS và báo cáo ghi hệ thống dùng **Oracle 23ai (28 bảng, Duality View)**, nhưng hiện web chỉ lưu file JSON.
Chế độ `Storage:Provider=Oracle` có sẵn công tắc, gói kết nối, script `run-oracle.ps1`, Docker và file schema,
riêng phần đọc/ghi (`OracleDataStore`) bị mất, chỉ còn khung giữ chỗ báo lỗi.

Mục tiêu là khi demo cho giảng viên: chạy một lệnh ở máy → web chạy, mọi dữ liệu lưu trong Oracle;
mở DBeaver thấy dữ liệu thật trong các bảng quan hệ, Duality View và view báo cáo; trả lời được câu hỏi
"vì sao chọn Oracle 23ai" bằng chính hệ thống đang chạy.

## 2. Phạm vi

**Mục tiêu**
- `Storage:Provider=Oracle` chạy được: mọi đọc/ghi của web (20 nhóm dữ liệu) nằm trong Oracle.
- Các bảng quan hệ trong schema có dữ liệu thật, tự cập nhật vài giây sau mỗi thao tác trên web.
- Trang "Nhật ký hoạt động" đọc từ Oracle; nhật ký cũng ghi vào bảng `AUDIT_LOGS`.
- `run-oracle.ps1` chạy được từ máy chưa có gì (chỉ cần Docker Desktop + .NET 8), không đụng container Oracle khác đang có trên máy.
- Lần chạy đầu tự nạp dữ liệu mẫu vào Oracle; dữ liệu giữ nguyên qua các lần tắt/mở (volume Docker).

**Không làm**
- Bản online (Vercel + Render) vẫn lưu file JSON, không đổi gì.
- Sửa dữ liệu trực tiếp trong DBeaver không phản ánh lên web (bảng quan hệ là bản sao, chỉ đọc theo nghĩa nghiệp vụ).
- Không viết lại nghiệp vụ (bán hàng, kho, khuyến mãi, đơn online…).

**Tuyệt đối tránh**
- Làm hỏng chế độ File hoặc bản online: build mặc định không cần gói Oracle, Dockerfile/Render không đổi.
- Làm web chậm hoặc báo lỗi khi lưu chỉ vì bước chép sang bảng quan hệ gặp sự cố.
- Lộ mật khẩu: chỉ chép mật khẩu đã băm; file `Database/.env` không commit.

## 3. Các cách đã cân nhắc

| Cách | Mô tả | Đánh đổi |
|---|---|---|
| **A (đã chọn)** | Lưu từng nhóm dữ liệu dạng JSON trong Oracle làm bản gốc, sau mỗi lần lưu chép sang các bảng quan hệ | Ít rủi ro, nghiệp vụ giữ nguyên; bảng quan hệ là bản sao |
| B | Chỉ lưu JSON trong Oracle | Nhanh nhất nhưng DBeaver chỉ thấy 1 bảng, 28 bảng trống → mâu thuẫn SRS |
| C | Viết lại web đọc/ghi thẳng 28 bảng | Đúng kiểu quan hệ nhất nhưng nhiều ngày, dễ vỡ nghiệp vụ trước hạn nộp |

Người dùng chọn **A**, và chỉ chạy Oracle ở máy để demo.

## 4. Thiết kế

### 4.1 Bảng gốc (thêm vào schema, app cũng tự tạo nếu thiếu)
- `APP_COLLECTIONS(name VARCHAR2 PK, doc JSON, updated_at TIMESTAMP)` — mỗi nhóm dữ liệu một dòng, kiểu JSON gốc của 23ai. Đây là nơi web đọc/ghi.
- `APP_AUDIT(id IDENTITY PK, at, actor, action, collection, entity_id, summary, old_value CLOB, new_value CLOB)` — nhật ký cho trang "Nhật ký hoạt động", giữ đúng định dạng `AuditRow` hiện tại.

### 4.2 `OracleDataStore` (thay khung giữ chỗ, chỉ biên dịch khi `UseOracle=true`, `#if ORACLE`)
- Cài đặt đủ `IDataStore`: `GetAllAsync/GetAsync` đọc `APP_COLLECTIONS`; `SaveAsync` ghi (MERGE) bản JSON + chèn dòng nhật ký vào `APP_AUDIT` và `AUDIT_LOGS` trong **một transaction**; `DeleteAsync`; `GetAuditAsync` đọc `APP_AUDIT` (lọc collection, mới nhất trước).
- `InitAsync`: kết nối, tạo `APP_COLLECTIONS`/`APP_AUDIT` nếu chưa có; Oracle không kết nối được → dừng với thông báo tiếng Việt rõ ràng.
- `AUDIT_LOGS`: `old_value/new_value` là JSON; giá trị nào không phải JSON hợp lệ (bị cắt 2000 ký tự) thì lưu dưới dạng chuỗi JSON. `user_id` để trống (nhật ký web ghi theo tên người thực hiện); tên người thực hiện và tóm tắt đưa vào `new_value` khi cần.

### 4.3 Chép sang bảng quan hệ (`RelationalSync`)
- Sau mỗi `SaveAsync`: đánh dấu cần đồng bộ, chạy **nền**, gộp các lần lưu dồn dập (chờ ~1 giây). Lúc khởi động chạy một lần (`ResyncAllAsync`).
- Mỗi lần đồng bộ: trong một transaction, xóa dữ liệu các bảng quan hệ (theo thứ tự khóa ngoại) rồi chèn lại toàn bộ từ `APP_COLLECTIONS` + danh sách tài khoản. Dữ liệu demo nhỏ (vài trăm dòng) nên dựng lại toàn bộ là đủ nhanh và đơn giản, không lệch.
- Dòng nào vi phạm ràng buộc thì bỏ qua dòng đó và ghi log; lỗi đồng bộ không làm hỏng thao tác của người dùng (bản gốc JSON đã lưu xong).
- `AUDIT_LOGS` (chỉ ghi thêm) và `SYSTEM_SETTINGS` (dữ liệu mẫu của schema) không bị xóa khi đồng bộ.
- Phần ánh xạ là code thuần (JSON → danh sách dòng), tách khỏi phần ghi Oracle để kiểm thử không cần Oracle.

### 4.4 Bảng ánh xạ

| Dữ liệu web | Bảng Oracle | Ghi chú |
|---|---|---|
| Tài khoản (`data/private/users.json`) | `ROLES`, `USERS` | 7 vai trò của web; chỉ mật khẩu đã băm |
| `partners-employee` | `EMPLOYEES` | Ghép tài khoản qua email (`account` = phần trước @) |
| `doctors` | `DOCTORS` | Ghép tài khoản bác sĩ theo tên nếu có |
| `partners-customer`, `pos-customers`, tài khoản khách | `CUSTOMERS` | Gộp trùng theo số điện thoại |
| `categories`, `products.manufacturer/origin`, `partners-supplier` | `CATEGORIES`, `MANUFACTURERS`, `SUPPLIERS` | |
| `products` | `MEDICINES` | Mã web → `medicine_code`; hoạt chất, hàm lượng, dạng bào chế, mô tả → cột JSON `attributes` |
| `inventory-stock` | `MEDICINE_BATCHES` | Ghép thuốc theo tên |
| `inventory-receipts` | `PURCHASE_ORDERS`, `PURCHASE_ORDER_ITEMS` | Trạng thái: Đã nhập kho→RECEIVED, Chờ xác nhận→ORDERED, Bản nháp→DRAFT, Đã hủy→CANCELLED |
| Phiếu nhập đã nhập kho, phiếu xuất/hủy, kiểm kê | `STOCK_MOVEMENTS` | Chỉ khi xác định được lô |
| `promotions` | `PROMOTIONS`, `PROMOTION_MEDICINES` | Theo phần trăm→PERCENT, Số tiền cố định→AMOUNT |
| `invoices` (tại quầy) + `orders` (online) | `ORDERS`, `ORDER_ITEMS`, `PAYMENTS` | Hóa đơn của đơn online gộp thành 1 dòng ONLINE; giảm giá tính lại để thỏa `total = subtotal − discount + shipping` |
| `notices` | `NOTIFICATIONS` | Thông báo của khách gắn tài khoản khách, còn lại gắn admin |
| `live-chat` | `CHAT_CONVERSATIONS`, `CHAT_MESSAGES` | |
| `returns`, `inventory-transfers`, `chatbot-medicines` | (chỉ ở `APP_COLLECTIONS`) | Schema không có bảng tương ứng |
| — | `CARTS`, `CART_ITEMS`, `PRESCRIPTIONS` | Để trống: giỏ hàng nằm ở trình duyệt, web chưa có chức năng đơn thuốc riêng |

Ngày giờ dạng `dd/MM/yyyy`, `HH:mm dd/MM/yyyy`… được đọc linh hoạt; không đọc được thì để trống (hoặc lấy thời điểm hiện tại nếu cột bắt buộc).

### 4.5 Sửa schema
- `EMPLOYEES.user_id`, `DOCTORS.user_id` cho phép trống (nhân viên/bác sĩ chưa có tài khoản); nếu giữ bắt buộc thì 2 bảng này gần như trống.
- Thêm `APP_COLLECTIONS`, `APP_AUDIT`.
- Bỏ phần seed vai trò 4 dòng (đồng bộ tự tạo 7 vai trò của web).

### 4.6 Chạy và cấu hình
- `docker-compose.oracle.yml`: cổng máy lấy từ `ORACLE_PORT` trong `Database/.env` (mặc định 1521). Trên máy đã có container khác chiếm 1521 thì đặt cổng khác (vd 1522); script phát hiện cổng bận và báo cách đổi.
- `run-oracle.ps1` dùng `ORACLE_PORT` cho chuỗi kết nối; các bước còn lại giữ nguyên.
- README: cách chạy, xem dữ liệu bằng DBeaver, cách xóa dữ liệu làm lại từ đầu (`docker compose ... down -v`).

## 5. Kiểm thử
- Test tự động cho phần ánh xạ (không cần Oracle): đủ dòng, quy đổi trạng thái, tổng tiền thỏa ràng buộc, gộp khách trùng, ghép tài khoản nhân viên.
- Chạy thật với Oracle trong Docker (cổng riêng): đăng nhập, bán hàng tại quầy, đặt đơn online, nhập kho, sửa thuốc → kiểm tra dữ liệu xuất hiện trong bảng/Duality View; tắt mở lại web → dữ liệu còn; trang Nhật ký đọc từ Oracle.
- Build mặc định (không Oracle) vẫn chạy, test frontend vẫn đạt.

## 6. Quyết định của người làm (đánh dấu để người dùng xem lại)
- Tài khoản đăng nhập vẫn lưu ở `data/private/users.json` như hiện nay và **được chép** sang `USERS`, không chuyển hẳn vào Oracle (tránh đụng phần đăng nhập vừa ổn định, và tránh lộ mã băm qua API dữ liệu chung).
- Dựng lại toàn bộ bảng quan hệ mỗi lần đồng bộ thay vì cập nhật từng dòng.
- `employees/doctors.user_id` đổi thành cho phép trống.

## 7. Để người làm tự quyết
- Nội dung cụ thể của cột JSON `attributes`, `preferences`, `payload`.
- Câu chữ log và thông báo lỗi.
