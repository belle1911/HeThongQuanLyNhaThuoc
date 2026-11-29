# Bù đủ yêu cầu Tuần 08 và làm đẹp giao diện — Thiết kế

Ngày: 29/11/2026 · Phạm vi: `PharmaSoft/ClientApp`, `PharmaSoft.Web/Seed`, 2 báo cáo cuối kỳ

## Mục đích

Cô Bảo Trân chấm theo danh sách "Yêu cầu xây dựng phần mềm" Tuần 08. Khi đối chiếu, web còn thiếu
**phân trang thật**, **cột STT**, **ảnh thuốc** và vài nút **xuất Excel**. Nhóm cũng thấy giao diện
"chưa đẹp": ảnh thuốc trống, chữ phụ nhạt và nhỏ, vài chi tiết lặp hoặc bị che.
Mục tiêu: cô kiểm tra mục nào cũng thấy có, và web nhìn sáng, gọn hơn — nhưng **vẫn khớp Figma**.

## Hướng đã chọn: B (bù đủ yêu cầu + làm đẹp nhẹ)

| Hướng | Nội dung | Lý do chọn / không chọn |
|---|---|---|
| A | Chỉ bù các mục thiếu | An toàn nhất nhưng giao diện vẫn "chưa đẹp" |
| **B** | A + làm đẹp nhẹ, giữ bố cục | **Được chọn**: sửa cả yêu cầu lẫn cảm giác, vẫn khớp Figma |
| C | Thiết kế lại toàn bộ | Loại: lệch Figma, rủi ro lỗi mới sát hạn nộp |

## Mục tiêu

1. **Phân trang thật** (10 dòng/trang, có ‹ 1 2 … ›, đổi bộ lọc thì về trang 1) cho:
   phiếu Kho (Nhập/Xuất/Điều chuyển/Kiểm kê), Tồn kho theo lô, Hóa đơn, Phiếu trả hàng,
   Tài khoản, Nhật ký hoạt động (cả `AuditLog` và nhật ký trong `SystemModules`).
   Bỏ nút "1 2" giả ở trang Kho.
2. **Cột STT** ở đầu mọi bảng danh sách chính (STT nối tiếp qua các trang: trang 2 bắt đầu từ 11):
   các bảng ở mục 1 + Nhà cung cấp / Khách hàng / Nhân viên. Thuốc đã có.
3. **Xuất Excel toàn bộ danh sách đang lọc** (không chỉ trang hiện tại) cho: phiếu Kho từng tab,
   Tồn kho, Tài khoản, Nhật ký. Dùng `lib/excel.ts` có sẵn.
4. **Ảnh thuốc**: 12 ảnh hộp thuốc minh họa dạng SVG tự vẽ (tên thuốc, hàm lượng, màu theo trường
   `color` của sản phẩm; không chép logo/bao bì thật) đặt ở `ClientApp/public/products/MED-xxxx.svg`;
   gán `"image": "/products/MED-xxxx.svg"` trong `Seed/products.json` để bản Render reset vẫn có ảnh.
5. **Làm đẹp nhẹ**:
   - Chữ phụ đậm hơn (xám ≈ `#5f6d66`), chữ nhỏ nhất 12px.
   - Thẻ thuốc ở Bán hàng bỏ dòng Barcode (vẫn tìm được bằng barcode).
   - Ảnh trong giỏ hàng Bán hàng thành ô vuông nhỏ, không kéo dài.
   - 4 ô lọc Cửa hàng có chữ mặc định rõ nghĩa ("Tất cả danh mục", "Tất cả hãng", …).
   - Dòng mô tả dưới tiêu đề trang riêng cho từng trang.
   - Menu trái cuộn được, mục cuối không bị ô "Cần hỗ trợ?" che.
   - Biểu đồ Tổng quan khi kỳ không có doanh thu: hiện thông báo "Chưa có doanh thu trong kỳ" thay vì trục toàn số 0.
   - Tài khoản Khách hàng: ẩn nút "Quét mã" ở thanh trên.
6. **Báo cáo**: chụp lại 22 ảnh, dựng lại 2 báo cáo 8-1, 8-2 (Word + PDF).

## Không làm

- Không đổi bố cục, màu thương hiệu, font, cấu trúc menu.
- Không làm SMS thật (OTP vẫn gửi qua email; báo cáo ghi rõ).
- Không đổi API Backend (chỉ đổi dữ liệu mẫu).

## Ràng buộc

- Test hết rồi mới commit/push: `npm test`, `npm run build` (cập nhật `wwwroot`), `dotnet test`, kiểm tra trên trình duyệt cả desktop và điện thoại.
- Ảnh trong `public/` được build sang cả `wwwroot` (Render) và Vercel.

## Cách làm (quyết định của Claude)

- Tạo `components/pharmasoft/Pagination.tsx` gồm hook `usePagination(rows, pageSize=10)` và component
  `<Pagination>` dùng chung, có unit test; áp dụng cho các bảng ở mục 1. Thuốc và Đối tác đang phân trang
  đúng thì giữ nguyên.
- SVG ảnh thuốc sinh bằng một script Node nhỏ trong scratchpad, file kết quả commit vào repo.
