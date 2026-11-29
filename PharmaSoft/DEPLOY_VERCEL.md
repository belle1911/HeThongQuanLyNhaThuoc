# Deploy PHARMASOFT: giao diện trên Vercel, backend trên VPS

Vercel không chạy được backend ASP.NET Core và không giữ được file dữ liệu, nên hệ thống chia làm hai phần:

```
Người dùng ──► https://<ten-du-an>.vercel.app      (giao diện React, Vercel)
                  └─ /api/*, /api-docs/*  ──►  BACKEND_URL  (ASP.NET Core + dữ liệu, VPS chạy Docker)
```

Trình duyệt chỉ làm việc với tên miền Vercel. Hàm `ClientApp/api/backend-proxy.ts` chuyển tiếp các request `/api` và `/api-docs` sang backend, nên không cần cấu hình CORS và Swagger vẫn mở được tại `https://<ten-du-an>.vercel.app/api-docs`.

## 1. Chuẩn bị code trên nhánh `main`

Vercel build từ nhánh `main`. Merge pull request có các file `ClientApp/vercel.json` và `ClientApp/api/backend-proxy.ts` vào `main` trước.
Lưu ý: merge vào `main` cũng kích hoạt GitHub Actions deploy lại backend trên VPS.

## 2. Tạo khóa bí mật cho proxy

Khóa này giúp backend biết IP thật của người dùng (để giới hạn số lần đăng nhập sai tính riêng từng người). Tạo một chuỗi ngẫu nhiên, ví dụ trong PowerShell:

```powershell
[guid]::NewGuid().ToString('N')
```

Dùng **cùng một chuỗi** cho Vercel (bước 3) và VPS (bước 4). Không đưa chuỗi này lên GitHub.

## 3. Tạo project trên Vercel

1. Vào https://vercel.com/new → mục **Import Git Repository** (không dùng "Clone", vì clone tạo repo mới và sẽ không tự deploy khi nhóm push code).
2. Chọn repo `belle1911/HeThongQuanLyNhaThuoc`. Nếu không thấy repo: chủ repo cần cài **Vercel GitHub App** cho repo này, hoặc tự tạo project từ tài khoản của chủ repo.
3. **Project Name**: chỉ dùng chữ thường, số và `-` (ví dụ `pharmasoft-nhom8`).
4. **Root Directory**: bấm *Edit* và chọn `PharmaSoft/ClientApp`. Framework tự nhận là **Vite**; lệnh build và thư mục `dist` đã khai báo sẵn trong `vercel.json`.
5. **Environment Variables**: thêm 2 biến:

   | Tên | Giá trị | Ví dụ |
   |---|---|---|
   | `BACKEND_URL` | Địa chỉ backend trên VPS, **không** có dấu `/` ở cuối | `https://api.ten-mien.vn` hoặc `http://123.45.67.89` |
   | `PROXY_KEY` | Chuỗi bí mật ở bước 2 | `3f9c…` |

6. Bấm **Deploy**. Từ lần sau, mỗi lần push lên `main` Vercel tự build lại.

Đổi biến môi trường sau khi đã deploy thì vào **Settings → Environment Variables**, sửa xong vào **Deployments → Redeploy** để áp dụng.

## 4. Cấu hình VPS

1. Trong thư mục `PharmaSoft` trên VPS (`/var/www/HeThongQuanLyNhaThuoc/PharmaSoft`), tạo file `.env` (đã có trong `.gitignore`):

   ```
   PROXY_KEY=<chuỗi bí mật ở bước 2>
   ```

2. Chạy lại container: `docker compose up -d --build` (hoặc push lên `main` để GitHub Actions tự chạy).
3. Nginx chuyển request vào `127.0.0.1:5000` cần gửi kèm IP và giao thức gốc:

   ```nginx
   location / {
       proxy_pass http://127.0.0.1:5000;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```

4. Nên dùng HTTPS cho backend (ví dụ chứng chỉ miễn phí Let's Encrypt qua `certbot --nginx`), rồi đặt `BACKEND_URL` là địa chỉ `https://...`.

## 5. Kiểm tra sau khi deploy

| Mở | Kết quả đúng |
|---|---|
| `https://<ten-du-an>.vercel.app` | Màn hình đăng nhập, có danh sách tài khoản mẫu |
| `https://<ten-du-an>.vercel.app/api/health` | `{"status":"ok","service":"PHARMASOFT",...}` |
| `https://<ten-du-an>.vercel.app/api-docs` | Trang Swagger của PHARMASOFT API |

## Lỗi thường gặp

| Hiện tượng | Nguyên nhân / cách xử lý |
|---|---|
| `Chưa cấu hình BACKEND_URL trên Vercel` | Thiếu biến `BACKEND_URL` hoặc chưa Redeploy sau khi thêm biến |
| `Không kết nối được máy chủ PHARMASOFT` (502) | Sai `BACKEND_URL`, VPS tắt, hoặc tường lửa chặn cổng 80/443 |
| Đăng nhập nhiều người cùng lúc bị báo "thao tác quá nhanh" | `PROXY_KEY` trên Vercel và VPS không giống nhau (hoặc chưa đặt), nên backend coi mọi người là một IP |
| Build lỗi trên Vercel | Kiểm tra **Root Directory** là `PharmaSoft/ClientApp` |

## Ghi cho báo cáo (Phần 4 – Xuất bản phần mềm)

- Website (FE): `https://<ten-du-an>.vercel.app`
- API (Swagger): `https://<ten-du-an>.vercel.app/api-docs`
- Backend (BE): địa chỉ `BACKEND_URL` trên VPS
