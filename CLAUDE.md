# CLAUDE.md — Đồ án Hệ thống quản lý nhà thuốc (PharmaSoft)

## Bối cảnh

- Người dùng: sinh viên năm 3, chuyên ngành Công nghệ phần mềm, trường **HUFLIT**.
- Môn học: **Công nghệ phần mềm nâng cao (CNPMNC)**.
- Đề tài: **Hệ thống quản lý nhà thuốc** (tên sản phẩm: PharmaSoft). Nhóm 8.
- Trả lời và viết tài liệu bằng **tiếng Việt**.

## Phạm vi làm việc

- Chỉ làm việc trong folder `CNPMNC` (`C:\Users\ilove\Downloads\Daihoc\CNPMNC`) và các thư mục con.
- Các tài liệu quan trọng nằm trong `CNPMNC`:
  - `NỘI DUNG BÁO CÁO CUỐI KỲ MÔN HỌC CÔNG NGHỆ PHẦN MÈM NÂNG CAO.docx` — yêu cầu báo cáo cuối kỳ (xem tóm tắt bên dưới).
  - `Nhom8_SRS.docx`, `Nhom8_Backlog.docx`, `Nhom8_BaoGia.PDF` — SRS, Backlog, Báo giá của nhóm.
  - `MẪU SRS.docx`, `Tuan_03_Backlog.pdf` — mẫu của giảng viên.
  - `CaiDatHeThong.docx` — hướng dẫn cài đặt hệ thống.
- Mã nguồn nằm trong repo `HeThongQuanLyNhaThuoc/PharmaSoft` (xem `PharmaSoft/README.md`):
  - `PharmaSoft.Web/` — Backend ASP.NET Core (.NET 8), API `/api/auth`, `/api/users`, `/api/shop`, `/api/pos`, `/api/orders`, `/api/search`, `/api/notices`, `/api/mail`, `/api/data`, `/api/audit`, `/api/health` (tài liệu tại `/api-docs`). Dữ liệu mẫu ở `PharmaSoft.Web/Seed`.
  - `ClientApp/` — Frontend React + Vite + Tailwind CSS (thiết kế từ Figma), build ra `PharmaSoft.Web/wwwroot`.
  - `Database/` — Oracle 23ai (28 bảng, Duality View), chạy bằng Docker. Chạy web trên Oracle ở máy: `PharmaSoft/run-oracle.ps1` (dữ liệu web lưu ở `APP_COLLECTIONS`, tự chép sang 26 bảng quan hệ). Bản online (Render) lưu vào PostgreSQL trên Neon (biến `DATABASE_URL`).
  - `PharmaSoft.Tests/` — test xUnit cho phần chép dữ liệu sang Oracle (`dotnet test PharmaSoft/PharmaSoft.Tests`).

## Bản deploy

| Thành phần | Link |
|---|---|
| Website (FE, Vercel) | https://pharmasoft-08.vercel.app |
| API – Swagger | https://pharmasoft-08.vercel.app/api-docs |
| Backend (BE, Render) | https://pharmasoft08.onrender.com |
| Mã nguồn (GitHub) | https://github.com/belle1911/HeThongQuanLyNhaThuoc |

- Giao diện: Vercel, project `pharmasoft-08`, build từ bản fork `phuocbinh2106/HeThongQuanLyNhaThuoc` (Root Directory `PharmaSoft/ClientApp`). Biến môi trường: `BACKEND_URL`, `PROXY_KEY`.
- Backend: Render, Web Service `pharmasoft08` (Docker, Root Directory `PharmaSoft`, gói Free). Biến môi trường: `PORT=8080`, `Proxy__Key` (trùng `PROXY_KEY` trên Vercel), `DATABASE_URL` (chuỗi kết nối Neon, không ghi vào repo).
- Cập nhật bản online: merge vào `belle1911/main` → **Sync fork** trên `phuocbinh2106` → Vercel và Render tự build lại.
- Render miễn phí: server ngủ sau 15 phút không dùng (lần mở đầu chờ 30–60 giây). Dữ liệu lưu ở Neon nên không mất khi ngủ hay deploy; `/api/health` báo `"storage":"Postgres"`. Muốn về dữ liệu mẫu: chạy `DROP TABLE app_collections, app_audit;` trong Neon rồi khởi động lại Render.
- Chi tiết: `PharmaSoft/DEPLOY_VERCEL.md`.

## Quy tắc làm việc

- **Tự động commit và push** sau mỗi lần hoàn thành một phần việc, **không cần xin quyền hay hỏi lại**. Viết commit message rõ ràng, ngắn gọn.
- **Test hết lỗi rồi mới commit và push** (chạy test, build, kiểm tra trên trình duyệt).
- **Mặc định dùng plugin superpowers** mỗi lần làm việc: lỗi → `superpowers:systematic-debugging`; tính năng mới → `superpowers:brainstorming` + `superpowers:writing-plans`; trước khi báo xong → `superpowers:verification-before-completion`.
- API mới phải có mô tả trên Swagger `/api-docs`.
- **Ưu tiên dùng các skill có sẵn** (brainstorming, writing-plans, docx, pdf, xlsx, pptx, artifact-design, ...).
- Với việc **thiết kế giao diện**, chủ động tìm thêm skill/plugin liên quan đến UI/UX, design system, Figma để dùng.
- Sửa giao diện trong `ClientApp/` xong thì chạy `npm run build` để cập nhật `wwwroot`.

## Thành viên nhóm (6 người)

| MSSV | Họ và tên |
|---|---|
| 24DH110200 | Tống Phước Bình |
| 24DH110190 | Hoàng Lê Bảo Linh |
| 24DH113513 | Đặng Huỳnh Hậu |
| 24DH112109 | Nguyễn Thị Khánh Uyên |
| 24DH112475 | Hoàng Hồng Minh Anh |
| 24DH113438 | Nguyễn Minh Thư |

## Chia nhóm nhỏ làm báo cáo Word

| Nhóm nhỏ | Thành viên |
|---|---|
| Nhóm 8-1 | Tống Phước Bình (24DH110200), Hoàng Lê Bảo Linh (24DH110190), Nguyễn Thị Khánh Uyên (24DH112109) |
| Nhóm 8-2 | Đặng Huỳnh Hậu (24DH113513), Nguyễn Minh Thư (24DH113438), Hoàng Hồng Minh Anh (24DH112475) |

Mỗi nhóm nhỏ làm **một báo cáo riêng** với tên đề tài riêng theo phần việc. Nội dung báo cáo bám theo phần chia nhỏ của nhóm đó:
- **8-1:** Phân tích yêu cầu, xây dựng Backend, API và cơ sở dữ liệu (kèm SRS/Backlog, kiểm thử API, triển khai Render).
- **8-2:** Thiết kế giao diện trên Figma và xây dựng Frontend (kèm kiểm thử giao diện, hướng dẫn sử dụng, triển khai Vercel).

Báo cáo nằm ở `CNPMNC/BaoCaoCuoiKy/` (Word + PDF), hướng dẫn chung cho cả nhóm: `CNPMNC/BaoCaoCuoiKy/HUONG_DAN_BAO_CAO_NHOM8.md`.

## Yêu cầu báo cáo cuối kỳ (tóm tắt từ file của giảng viên)

Luôn đọc lại file `NỘI DUNG BÁO CÁO CUỐI KỲ ...docx` trước khi làm báo cáo. Tóm tắt:

- **Bìa** theo mẫu trường, có logo và tên trường HUFLIT.
- **Phần 1 — Phân công công việc:** đánh giá tỷ trọng đóng góp trên tổng 100%, chỉ đánh giá 2–3 thành viên trong nhóm nhỏ. Phải đánh giá công tâm.
- **Phần 2 — Đặc tả yêu cầu phần mềm (SRS):** mô tả hệ thống, Backlog, công nghệ dùng cho BE, FE, DB, và **giải thích tại sao chọn kết hợp như vậy** (giảng viên luôn hỏi phần này, cần lập luận thuyết phục).
- **Phần 3 — Hướng dẫn sử dụng:** có hình ảnh kèm hướng dẫn rõ ràng, dễ hiểu.
- **Phần 4 — Xuất bản phần mềm:** ghi link website FE, BE, API (Swagger), Figma và các link khác.
- **Phần 5 — Hướng phát triển:** viết gọn, nêu chức năng có ích cho thực tế.

**Lưu ý bắt buộc:**
- Không cảm ơn giảng viên.
- Không giới thiệu chi tiết công nghệ, chỉ nêu tên.
- **Không vẽ use case, sơ đồ** (vẽ vào sẽ bị trừ điểm).

**Quy trình buổi báo cáo:** nhập thông tin nhóm vào file Excel (sheet học phần của nhóm trưởng) → nộp báo cáo PDF vào thư mục "Báo cáo PDF" → nộp file chấm bài vào thư mục "Phieu Van Dap Word" → gặp trợ giảng chấm trước → gặp cô → ký tên sau khi có điểm.
