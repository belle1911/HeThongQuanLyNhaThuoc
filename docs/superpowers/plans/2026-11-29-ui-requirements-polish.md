# Bù đủ yêu cầu Tuần 08 và làm đẹp giao diện — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Phân trang thật + cột STT + xuất Excel cho mọi danh sách chính, ảnh thuốc minh họa trong dữ liệu mẫu, và làm đẹp nhẹ — giữ nguyên bố cục Figma.

**Architecture:** Logic phân trang thuần ở `src/lib/paging.ts` (test bằng `node --test`), component dùng chung `Pagination.tsx` (hook `usePagination` + `<Pagination>`). Ảnh thuốc là SVG tĩnh trong `ClientApp/public/products/`, gán qua `Seed/products.json`. Làm đẹp bằng CSS nối cuối `index.css` và sửa nhỏ trong component.

**Tech Stack:** React 18 + TypeScript + Vite, SheetJS (`lib/excel.ts`), `node --test` (Node 26 chạy thẳng `.ts`).

**Spec:** `docs/superpowers/specs/2026-11-29-ui-requirements-polish-design.md`

## Global Constraints

- 10 dòng/trang; đổi bộ lọc/tìm kiếm → về trang 1.
- STT nối tiếp qua trang: `(page-1)*10 + i + 1`.
- Excel xuất **toàn bộ danh sách đang lọc**, không chỉ trang hiện tại.
- Không đổi bố cục, màu thương hiệu `#16834a`, font, menu, API Backend.
- Chữ phụ xám ≈ `#5f6d66`; chữ nhỏ nhất 12px.
- Ảnh: `/products/MED-xxxx.svg`, tự vẽ, không logo/bao bì thật.
- Trước commit: `npm test`, `npm run build`, `dotnet test PharmaSoft/PharmaSoft.Tests`, kiểm tra trình duyệt desktop + mobile.

## Review Focus

1. Xóa/lọc làm danh sách ngắn lại khi đang ở trang cuối → trang phải tự kẹp về trang hợp lệ, không hiện bảng trống. (Test `paginate` kẹp trang, Task 1.)
2. Danh sách rỗng → "Hiển thị 0", 1 trang, nút ‹ › đều tắt. (Test, Task 1.)
3. Nhiều trang (>7) → nút trang rút gọn dạng `1 … 4 5 6 … 12`, không tràn ngang trên điện thoại. (Test `pageNumbers`, Task 1.)
4. Ảnh SVG lỗi/không tải được → `ProductImage` vẫn rơi về ô giữ chỗ (đã có `onError`). (Test seed: mọi `image` trỏ tới file tồn tại, Task 4.)
5. Biểu đồ Tổng quan kỳ có doanh thu vẫn vẽ bình thường; chỉ kỳ toàn 0 mới hiện thông báo. (Kiểm tra trình duyệt, Task 6.)

---

### Task 1: Logic phân trang dùng chung

**Files:**
- Create: `PharmaSoft/ClientApp/src/lib/paging.ts`
- Create: `PharmaSoft/ClientApp/src/components/pharmasoft/Pagination.tsx`
- Test: `PharmaSoft/ClientApp/src/tests/pharmasoft.test.js`

**Interfaces:**
- Produces:
  - `export const PAGE_SIZE = 10`
  - `paginate<T>(rows: T[], page: number, pageSize = PAGE_SIZE): { page: number; totalPages: number; items: T[]; start: number }` — `page` đã kẹp vào `[1,totalPages]`, `totalPages >= 1`, `start` = chỉ số (0-based) dòng đầu trang → STT = `start + i + 1`.
  - `pageNumbers(current: number, total: number): (number | '…')[]` — ≤7 trang thì liệt kê hết; nhiều hơn thì `1, …, current-1, current, current+1, …, total`.
  - `usePagination<T>(rows: T[], resetKey?: unknown)` → `{ page, setPage, totalPages, items, start }`; về trang 1 khi `resetKey` đổi.
  - `<Pagination page totalPages total shown noun onPage />` — render `div.pagination` giống markup hiện có ("Hiển thị **n** trong tổng số **m** {noun}" + nút).

- [ ] **Step 1: Viết test hỏng**

```js
import { paginate, pageNumbers } from '../lib/paging.ts'
test('Phân trang: chia 10 dòng/trang và tính STT bắt đầu', () => {
  const rows = Array.from({ length: 23 }, (_, i) => i)
  const p2 = paginate(rows, 2)
  assert.strictEqual(p2.totalPages, 3); assert.strictEqual(p2.start, 10)
  assert.deepStrictEqual(p2.items, [10,11,12,13,14,15,16,17,18,19])
})
test('Phân trang: trang vượt quá thì kẹp về trang cuối; rỗng thì 1 trang', () => {
  assert.strictEqual(paginate([1,2,3], 5).page, 1)
  const e = paginate([], 1); assert.strictEqual(e.totalPages, 1); assert.deepStrictEqual(e.items, [])
})
test('Phân trang: rút gọn nút trang khi nhiều trang', () => {
  assert.deepStrictEqual(pageNumbers(1, 5), [1,2,3,4,5])
  assert.deepStrictEqual(pageNumbers(5, 12), [1,'…',4,5,6,'…',12])
  assert.deepStrictEqual(pageNumbers(1, 12), [1,2,'…',12])
})
```

- [ ] **Step 2:** `npm test` → FAIL (không tìm thấy `../lib/paging.ts`).
- [ ] **Step 3:** Viết `paging.ts` và `Pagination.tsx` theo Interfaces. `usePagination` dùng `useState` + `useEffect(() => setPage(1), [resetKey])`, gọi `paginate` để kẹp.
- [ ] **Step 4:** `npm test` → PASS.

### Task 2: Kho — phân trang thật, STT, Excel

**Files:** Modify `PharmaSoft/ClientApp/src/components/pharmasoft/InventoryManagement.tsx`, `PharmaSoft/ClientApp/src/lib/excel.ts`

**Interfaces:** Consumes Task 1. Produces cột Excel `STOCK_COLUMNS`, `INVENTORY_DOC_COLUMNS` trong `excel.ts`.

- [ ] **Step 1:** Bảng phiếu (Nhập/Xuất/Điều chuyển/Kiểm kê): thêm `<th>STT</th>` đầu, dùng `usePagination(rows, tab+query+status)`, thay khối pagination giả `‹ 1 2 ›` bằng `<Pagination noun="chứng từ">`.
- [ ] **Step 2:** Bảng Tồn kho theo lô: thêm STT + phân trang (`noun="lô thuốc"`).
- [ ] **Step 3:** Nút "Xuất Excel" cạnh "In danh sách" cho phiếu (tên file theo tab: `phieu-nhap-kho`, `phieu-xuat-kho`, `phieu-dieu-chuyen`, `phieu-kiem-ke`) và cho Tồn kho (`ton-kho`), xuất toàn bộ `rows` đã lọc.
- [ ] **Step 4:** Thêm test vào `pharmasoft.test.js`: `STOCK_COLUMNS` và `INVENTORY_DOC_COLUMNS` có cột `stt` đứng đầu và mỗi cột có `label`. `npm test` → PASS.

### Task 3: Hóa đơn, Trả hàng, Tài khoản, Nhật ký, Đối tác — STT + phân trang + Excel

**Files:** Modify `BillingManagement.tsx`, `AccountManagement.tsx`, `AuditLog.tsx`, `SystemModules.tsx`, `BusinessPartners.tsx`, `lib/excel.ts`

**Interfaces:** Consumes Task 1. Produces `ACCOUNT_COLUMNS`, `AUDIT_COLUMNS` trong `excel.ts`.

- [ ] **Step 1:** Hóa đơn và Phiếu trả hàng: STT + `usePagination` + `<Pagination noun="hóa đơn" | "phiếu trả">`.
- [ ] **Step 2:** Tài khoản (bảng người dùng, không phải bảng phân quyền): STT + phân trang + nút "Xuất Excel" (`tai-khoan`; cột: STT, họ tên, tên đăng nhập, email, vai trò, trạng thái — không xuất mật khẩu/token).
- [ ] **Step 3:** `AuditLog.tsx` và bảng nhật ký trong `SystemModules.tsx`: STT + phân trang + "Xuất Excel" (`nhat-ky-hoat-dong`).
- [ ] **Step 4:** Đối tác (NCC/KH/NV): chỉ thêm cột STT (`start + i + 1`), giữ phân trang hiện có. Excel các file trên thêm cột STT.
- [ ] **Step 5:** Test: `ACCOUNT_COLUMNS` không có cột nào chứa `password`/`token`; `npm test` → PASS.

### Task 4: Ảnh thuốc minh họa

**Files:**
- Create: `PharmaSoft/ClientApp/public/products/MED-0001.svg` … `MED-0012.svg`
- Modify: `PharmaSoft/PharmaSoft.Web/Seed/products.json` (thêm `"image"` cho 12 sản phẩm)
- Test: `pharmasoft.test.js`

- [ ] **Step 1: Test hỏng**

```js
test('Seed: 12 thuốc đều có ảnh và file ảnh tồn tại', () => {
  const products = JSON.parse(readFileSync(new URL('../../../PharmaSoft.Web/Seed/products.json', import.meta.url), 'utf8'))
  assert.strictEqual(products.length, 12)
  for (const p of products) {
    assert.strictEqual(p.image, `/products/${p.id}.svg`)
    assert.ok(readFileSync(new URL(`../../public${p.image}`, import.meta.url), 'utf8').includes('<svg'))
  }
})
```

- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Script Node trong scratchpad sinh SVG 400×400: hộp thuốc phối cảnh nhẹ, dải màu theo `color` của sản phẩm (green/blue/cyan/orange/purple/red/yellow/gray), tên thuốc + hàm lượng + dạng bào chế, chữ "PharmaSoft" nhỏ; không logo thật. Ghi `image` vào `products.json` (giữ nguyên định dạng 2 space, UTF-8).
- [ ] **Step 4:** `npm test` → PASS. Kiểm tra `dotnet test` vẫn 13/13 (mapper đọc seed).

### Task 5: Làm đẹp — chữ, thẻ thuốc, bộ lọc, menu

**Files:** Modify `index.css` (nối cuối), `SalesPOS.tsx`, `CustomerStore.tsx`, `App.tsx`

- [ ] **Step 1:** CSS: `.muted`, chữ phụ trong bảng/thẻ (`small`, `.card p`…) màu `#5f6d66`; nâng các cỡ 10–11px của chữ phụ lên 12px.
- [ ] **Step 2:** `SalesPOS.tsx`: bỏ dòng "Barcode:" trên thẻ thuốc (tìm theo barcode vẫn giữ); ảnh trong giỏ thành ô vuông 44×44.
- [ ] **Step 3:** `CustomerStore.tsx`: option đầu 4 ô lọc thành "Tất cả danh mục", "Tất cả hãng", "Tất cả xuất xứ"/"Mọi mức giá" (theo đúng ý nghĩa từng ô) — giá trị lọc "Tất cả" vẫn hoạt động.
- [ ] **Step 4:** `App.tsx`: mô tả dưới tiêu đề riêng theo từng trang (map theo id trang; mặc định giữ câu cũ cho Tổng quan); ẩn nút "Quét mã" khi vai trò là khách hàng; menu trái cuộn được, ô "Cần hỗ trợ?" không che mục cuối.

### Task 6: Tổng quan — biểu đồ trống

**Files:** Modify `Dashboard.tsx` (hoặc `charts/BarChart.tsx` nếu biểu đồ ngày vẽ ở đó)

- [ ] **Step 1:** Khi mọi giá trị của biểu đồ "Doanh thu theo ngày" = 0 → hiện ô `.empty-state` "Chưa có doanh thu trong kỳ — chọn kỳ khác để xem" thay cho trục toàn số 0.
- [ ] **Step 2:** Kiểm tra trình duyệt: "Hôm nay" (trống) hiện thông báo; "30 ngày qua" vẫn vẽ cột.

### Task 7: Kiểm thử tổng, build, commit

- [ ] **Step 1:** `npm test` (ClientApp) → tất cả PASS; `npm run build` → OK; `dotnet test PharmaSoft/PharmaSoft.Tests` → 13/13.
- [ ] **Step 2:** Chạy web local, đăng nhập admin, kiểm tra: Kho (4 tab), Tồn kho, Hóa đơn, Trả hàng, Tài khoản, Nhật ký → STT, chuyển trang, Excel tải được; Bán hàng, Cửa hàng (customer01) có ảnh; viewport mobile 375px không tràn.
- [ ] **Step 3:** Commit + push + mở PR.

### Task 8: Báo cáo

- [ ] **Step 1:** Chạy lại `report/shots.js` (22 ảnh) trên bản local mới.
- [ ] **Step 2:** `node build.js` → `assemble.ps1 -NoToc` → `finalize.ps1` cho 8-1 và 8-2; cập nhật đoạn OTP ghi rõ "gửi qua email"; render vài trang kiểm tra.
- [ ] **Step 3:** Gửi 2 PDF cho người dùng.
