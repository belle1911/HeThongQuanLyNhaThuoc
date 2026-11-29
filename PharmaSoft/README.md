# PHARMASOFT (ASP.NET Core + giao diện Figma + lưu dữ liệu thật)

## Bản chạy online
| Thành phần | Link |
|---|---|
| Website (FE, Vercel) | https://pharmasoft-08.vercel.app |
| API – Swagger | https://pharmasoft-08.vercel.app/api-docs |
| Backend (BE, Render) | https://pharmasoft08.onrender.com |
| Mã nguồn (GitHub) | https://github.com/belle1911/HeThongQuanLyNhaThuoc |

Giao diện chạy trên Vercel, backend chạy trên Render (gói miễn phí): server ngủ sau 15 phút không dùng nên lần mở đầu chờ khoảng 30–60 giây,
và dữ liệu tự reset về dữ liệu mẫu mỗi khi server khởi động lại. Cách deploy: [DEPLOY_VERCEL.md](DEPLOY_VERCEL.md).

## Chạy ngay (chỉ cần .NET SDK 8 trở lên)
```powershell
cd PharmaSoft.Web
dotnet run
```
Mở http://localhost:5080. Dữ liệu thêm/sửa/xóa được **lưu vào thư mục `PharmaSoft.Web/data`** (file JSON), tắt máy bật lại vẫn còn,
mở bằng trình duyệt khác vẫn thấy. Lịch sử thao tác nằm ở menu **Nhật ký hoạt động** (chỉ Quản trị viên và Quản lý).

## Đăng nhập thử
| Vai trò | Tài khoản | Mật khẩu |
|---|---|---|
| Quản trị viên | admin | Admin@123 |
| Quản lý | manager01 | Manager@123 |
| Dược sĩ | duocsi01 | Duocsi@123 |
| Thu ngân | cashier01 | Cashier@123 |
| Nhân viên kho | warehouse01 | Warehouse@123 |
| Bác sĩ | doctor01 | Doctor@123 |
| Khách hàng | customer01 | Customer@123 |

Màn hình đăng nhập có danh sách tài khoản mẫu (lấy từ server). Tài khoản nào đã đổi mật khẩu sẽ tự ẩn khỏi danh sách.

Xóa toàn bộ dữ liệu đã lưu để về dữ liệu mẫu ban đầu: tắt app, xóa thư mục `PharmaSoft.Web/data`.
Dữ liệu mẫu nằm ở `PharmaSoft.Web/Seed/*.json`, được nạp tự động khi collection chưa có dữ liệu.

## Đăng nhập, đăng ký và phân quyền
- Mật khẩu được băm PBKDF2 trên server (`data/private/users.json`), không bao giờ gửi về giao diện.
- Đăng nhập trả về token, giao diện gửi kèm header `Authorization: Bearer <token>`. Không chọn "Ghi nhớ đăng nhập" thì phiên hết hạn sau 12 giờ, có chọn thì 30 ngày.
- Sai mật khẩu 5 lần thì tài khoản bị khóa đăng nhập 5 phút. Mỗi IP gọi API xác thực tối đa 30 lần/phút.
- Đăng ký khách hàng và quên mật khẩu đều xác minh bằng OTP 6 số (hết hạn 5 phút, tối đa 5 lần nhập sai).
  Chưa cấu hình SMTP thì mã OTP hiện ngay trên màn hình (chế độ demo). Muốn gửi email thật, điền mục `Smtp` trong `appsettings.json`.
- Mỗi vai trò chỉ đọc/ghi được một số collection; server kiểm tra ở mọi request (xem `PharmaSoft.Web/Auth/Permissions.cs` hoặc `GET /api/auth/permissions`).
  Khách hàng chỉ thấy đơn hàng của chính mình, không thấy giá nhập; đặt/hủy đơn qua `/api/shop` (server kiểm tra tồn kho, hạn dùng, mã khuyến mãi).
- Quản trị viên / Quản lý quản lý tài khoản ở menu **Quản lý tài khoản** (`/api/users`). Quản lý không sửa được tài khoản Quản trị viên / Quản lý.
- Thử API tại http://localhost:5080/api-docs: gọi `POST /api/auth/login`, bấm **Authorize** và dán token.

## Nghiệp vụ xử lý trên server
| API | Chức năng |
|---|---|
| `POST /api/pos/checkout` | Bán tại quầy: kiểm tra tồn, hạn dùng, tiền khách đưa; trừ kho theo lô hết hạn sớm nhất trước (FEFO); tạo hóa đơn; cộng điểm thành viên (1 điểm / 10.000 VNĐ) |
| `POST /api/shop/orders` | Khách đặt hàng online (cũng trừ kho FEFO, đơn có thuốc kê đơn chờ dược sĩ duyệt) |
| `POST /api/orders/{id}/status` | Xử lý đơn online: duyệt đơn thuốc → giao hàng → hoàn tất, xác nhận thanh toán |
| `POST /api/orders/{id}/cancel` | Hủy đơn, hoàn lại đúng các lô đã trừ |
| `GET /api/search?q=` | Tìm thuốc / đơn hàng / khách hàng (ô tìm kiếm trên cùng, phím tắt Ctrl + K) |
| `POST /api/notices/read` | Đánh dấu thông báo đã đọc (khách hàng chỉ thấy thông báo của mình) |
| `POST /api/mail/invoice` | Gửi hóa đơn qua email (cần cấu hình SMTP) |
| `POST /api/auth/phone/send-otp`, `/verify` | Xác minh số điện thoại bằng OTP |

### Mã giảm giá (quy tắc chung cho POS và đặt hàng online, tính trên server)
- Đơn tối thiểu và tiền giảm tính trên **giá đã trừ giảm giá sản phẩm** (không giảm chồng trên giá gốc).
- Phạm vi: **Toàn bộ đơn hàng**, **Danh mục <tên>**, **Thuốc được chọn** (chọn từng thuốc), **Khách hàng mới** (chưa có đơn nào).
- Giới hạn **tổng lượt** và **số lần mỗi khách** được dùng; hủy đơn tự trả lại lượt.
- `POST /api/promotions/check` kiểm tra trước mã cho giỏ hàng; `GET /api/promotions/available` liệt kê mã đang chạy cho khách chọn.
- Lưu khuyến mãi sai (mã trùng, % > 100, ngày sai, chưa chọn thuốc...) bị server từ chối.
- Mã mẫu đang chạy: `HEALTH10`, `VITAMIN20` (danh mục Vitamin), `GIAM50` (tối đa 2 lần/khách), `KHACHMOI` (khách mới), `GIAMDAU15` (Panadol, Efferalgan).

Thông báo được tạo tự động khi có đơn online mới, khi thuốc xuống dưới mức tồn tối thiểu và khi đơn của khách đổi trạng thái.
Thuốc đã có giao dịch không bị xóa hẳn mà chuyển sang **Ngừng kinh doanh** (có thể kinh doanh lại).

## Deploy
Giao diện trên Vercel (project `pharmasoft-08`, build từ bản fork `phuocbinh2106/HeThongQuanLyNhaThuoc`), backend trên Render (Web Service `pharmasoft08`, chạy `Dockerfile`).
Cập nhật bản online: merge code vào repo `belle1911`, rồi bấm **Sync fork** trên bản fork; Vercel và Render tự build lại.
Hướng dẫn chi tiết và cách xử lý lỗi: [DEPLOY_VERCEL.md](DEPLOY_VERCEL.md).

## Chạy với Oracle 23ai + Docker + DBeaver (1 lệnh)
Mở Docker Desktop (đợi Running), mở thư mục PharmaSoft trong VS Code, vào Terminal và gõ:
```powershell
powershell -ExecutionPolicy Bypass -File .\run-oracle.ps1
```
(hoặc bấm đúp `run-oracle.bat`). Script tự: bật Oracle -> cấp quyền -> tạo 28 bảng + Duality View -> chạy web tại http://localhost:5080.
Mật khẩu nằm trong `Database/.env`. Kết nối DBeaver: Host `localhost`, Port `1521`, Service name `FREEPDB1`, User `pharmasoft`.
Dữ liệu web lưu vào `APP_DATA` (JSON) và `APP_AUDIT`, đồng thời tự đồng bộ xuống các bảng quan hệ (medicines, orders, customers, ...). Xóa trên web = xóa mềm. Lỗi đồng bộ từng dòng nằm trong bảng `SYNC_LOG`.
Nếu có lỗi: gửi file `Database/schema-log.txt` hoặc nội dung terminal.

## Cấu trúc
- `PharmaSoft.Web/` : ASP.NET Core. `wwwroot/` là giao diện đã build. API: `/api/auth`, `/api/users`, `/api/shop`, `/api/pos`, `/api/orders`, `/api/search`, `/api/notices`, `/api/mail`, `/api/data`, `/api/audit`, `/api/health` (tài liệu tại `/api-docs`).
  `Auth/` xác thực + phân quyền, `Shop/` đặt hàng, `Storage/` lưu trữ + nạp dữ liệu mẫu, `Seed/` dữ liệu mẫu.
- `ClientApp/`      : mã nguồn giao diện (React) từ Figma. Sửa xong chạy `npm install` rồi `npm run build` (kết quả ghi vào `wwwroot`).
- `Database/`       : schema Oracle 23ai đầy đủ (28 bảng, Duality View) để phát triển tiếp.
