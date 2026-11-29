# Deploy PHARMASOFT: giao diện trên Vercel, backend trên Render

## Bản đang chạy

| Thành phần | Link |
|---|---|
| Website (FE, Vercel) | https://pharmasoft-08.vercel.app |
| API – Swagger | https://pharmasoft-08.vercel.app/api-docs |
| Backend (BE, Render) | https://pharmasoft08.onrender.com |

```
Người dùng ──► https://pharmasoft-08.vercel.app         (giao diện React, Vercel)
                  └─ /api/*, /api-docs/*  ──►  https://pharmasoft08.onrender.com  (ASP.NET Core, Render)
```

Vercel không chạy được backend ASP.NET Core và không giữ được file dữ liệu, nên backend chạy riêng trên Render (bằng `Dockerfile` có sẵn).
Trình duyệt chỉ làm việc với tên miền Vercel. Hàm `ClientApp/api/backend-proxy.ts` chuyển tiếp `/api` và `/api-docs` sang backend, nên không cần cấu hình CORS.

## Cập nhật bản online

1. Merge code vào `main` của repo gốc `belle1911/HeThongQuanLyNhaThuoc`.
2. Vào bản fork `phuocbinh2106/HeThongQuanLyNhaThuoc` trên GitHub, bấm **Sync fork → Update branch**.
3. Vercel và Render tự build lại từ nhánh `main` của bản fork (Render khoảng 5–10 phút, Vercel khoảng 1 phút).

Vercel và Render kết nối với **bản fork** vì repo gốc thuộc tài khoản khác. Vercel chỉ import được repo khi Vercel GitHub App được cài trên tài khoản chủ repo.

## Lưu ý gói miễn phí của Render

- Server tự ngủ sau 15 phút không có ai dùng; lần mở đầu chờ khoảng 30–60 giây. Trước buổi demo, mở trang trước vài phút.
- Nếu chưa cấu hình database, dữ liệu lưu trên ổ đĩa tạm của container: mỗi lần server khởi động lại hoặc deploy bản mới, dữ liệu **reset về dữ liệu mẫu** (`PharmaSoft.Web/Seed`). Cấu hình Postgres miễn phí như dưới đây để dữ liệu được giữ lại.

## Lưu dữ liệu lâu dài bằng PostgreSQL miễn phí (Neon)

Khi có biến môi trường `DATABASE_URL`, backend tự lưu toàn bộ dữ liệu (thuốc, kho, đơn hàng, tài khoản, nhật ký) vào Postgres thay cho file. Lần chạy đầu tiên tự tạo bảng và nạp dữ liệu mẫu; các lần khởi động sau giữ nguyên dữ liệu.

1. Vào https://neon.tech → đăng ký (đăng nhập bằng GitHub được) → **Create project**, chọn vùng **Singapore** (gần Render Singapore, nhanh nhất), đặt tên database, ví dụ `pharmasoft`.
2. Trong project, bấm **Connect** → chọn **Connection string** → chép chuỗi dạng `postgresql://<user>:<mật khẩu>@ep-....neon.tech/pharmasoft?sslmode=require`.
3. Trên Render → Web Service `pharmasoft08` → **Environment** → thêm biến `DATABASE_URL` = chuỗi vừa chép → **Save changes** (Render tự khởi động lại).
4. Kiểm tra `https://pharmasoft08.onrender.com/api/health` thấy `"storage":"Postgres"` là xong.

- Chuỗi kết nối có mật khẩu database: chỉ dán vào Render, **không** ghi vào file trong repo.
- Dữ liệu cũ trên Render (file tạm) không được chuyển sang; Postgres bắt đầu từ dữ liệu mẫu.
- Muốn quay về dữ liệu mẫu: trong Neon mở **SQL Editor** chạy `DROP TABLE app_collections, app_audit;` rồi khởi động lại server trên Render.
- Chạy trên máy với Postgres: đặt `ConnectionStrings:Postgres` (hoặc `DATABASE_URL`) trong `PharmaSoft.Web/appsettings.Local.json` (file này không được đưa lên GitHub).

---

## Cách đã cấu hình (làm lại từ đầu nếu cần)

### 1. Fork repo
Trên GitHub, bấm **Fork** repo `belle1911/HeThongQuanLyNhaThuoc` về tài khoản của mình.

### 2. Backend trên Render
1. https://render.com → đăng nhập bằng GitHub → **New + → Web Service** → chọn bản fork.
2. Cấu hình:

   | Ô | Giá trị |
   |---|---|
   | Name | `pharmasoft08` (quyết định địa chỉ `https://<name>.onrender.com`) |
   | Language | `Docker` |
   | Branch | `main` |
   | Region | `Singapore` |
   | Root Directory | `PharmaSoft` |
   | Dockerfile Path | `./Dockerfile` |
   | Instance Type | `Free` |

3. **Environment Variables**:

   | Key | Value |
   |---|---|
   | `PORT` | `8080` |
   | `Proxy__Key` | bấm **Generate** để tạo chuỗi bí mật, chép lại để dùng cho Vercel |

4. **Advanced → Health Check Path**: `/api/health` → **Deploy web service**.
5. Kiểm tra: mở `https://<name>.onrender.com/api/health` thấy `{"status":"ok",...}`.

### 3. Giao diện trên Vercel
1. https://vercel.com/new → **Import Git Repository** (không dùng "Clone") → chọn bản fork.
2. **Project Name**: chữ thường, số, dấu `-` (ví dụ `pharmasoft-08`).
3. **Root Directory**: `PharmaSoft/ClientApp`. **Application Preset**: Vite. Lệnh build và thư mục `dist` đã khai báo trong `vercel.json`.
4. **Settings → Environment Variables** (không phải mục *Domains*), tích môi trường **Production**:

   | Key | Value |
   |---|---|
   | `BACKEND_URL` | `https://<name>.onrender.com` (không có dấu `/` ở cuối) |
   | `PROXY_KEY` | cùng chuỗi với `Proxy__Key` trên Render |

5. **Deployments → ⋯ → Redeploy**. Biến môi trường chỉ có hiệu lực ở lần deploy **sau khi** lưu biến.

`PROXY_KEY` giúp backend biết IP thật của người dùng khi request đi qua Vercel, để giới hạn số lần đăng nhập (30 lần/phút) tính riêng từng người.

`Proxy__Key` trên Render còn là khóa ký token đăng nhập (nếu không đặt riêng `Auth__TokenKey`). Nhờ vậy khi Render ngủ dậy hoặc deploy lại, người dùng **không bị đăng xuất**. Đổi khóa này thì mọi người phải đăng nhập lại.

## Kiểm tra sau khi deploy

| Mở | Kết quả đúng |
|---|---|
| `https://pharmasoft-08.vercel.app` | Màn hình đăng nhập, có danh sách tài khoản mẫu |
| `https://pharmasoft-08.vercel.app/api/health` | `{"status":"ok","service":"PHARMASOFT",...}` |
| `https://pharmasoft-08.vercel.app/api-docs` | Trang Swagger của PHARMASOFT API |

## Lỗi thường gặp

| Hiện tượng | Nguyên nhân / cách xử lý |
|---|---|
| `Chưa cấu hình BACKEND_URL trên Vercel` | Thiếu biến `BACKEND_URL`, biến không gắn môi trường Production, hoặc chưa Redeploy sau khi lưu biến |
| `Không kết nối được máy chủ PHARMASOFT` (502) | Sai `BACKEND_URL` hoặc service Render đang lỗi; xem tab **Logs** trên Render |
| Trang chờ rất lâu ở lần mở đầu | Server Render đang thức dậy sau khi ngủ, chờ khoảng 1 phút |
| Domain báo "Invalid Configuration" trên Vercel | Đã nhập địa chỉ Render vào mục **Domains**; xóa đi và khai báo ở **Environment Variables** |
| Đang dùng thì bị văng ra trang đăng nhập | Thiếu `Proxy__Key` trên Render (token ký bằng khóa ngẫu nhiên, mất khi server khởi động lại) hoặc vừa đổi khóa |
| Nhiều người đăng nhập cùng lúc bị "thao tác quá nhanh" | `PROXY_KEY` (Vercel) và `Proxy__Key` (Render) không giống nhau |
| Build lỗi trên Vercel | Kiểm tra **Root Directory** là `PharmaSoft/ClientApp` |

## Phương án VPS (khi nhóm có VPS riêng)

Backend có thể chạy trên VPS bằng `docker compose up -d --build` trong thư mục `PharmaSoft` (dữ liệu giữ lâu dài trong `pharmasoft-data`).
Khai báo 3 secret `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` trên GitHub thì workflow **Deploy VPS** tự deploy mỗi lần có code mới vào `main`
(chưa khai báo thì workflow tự bỏ qua). Đặt `PROXY_KEY=<chuỗi bí mật>` trong file `PharmaSoft/.env` trên VPS, Nginx chuyển tiếp với
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, rồi đổi `BACKEND_URL` trên Vercel sang địa chỉ VPS.
