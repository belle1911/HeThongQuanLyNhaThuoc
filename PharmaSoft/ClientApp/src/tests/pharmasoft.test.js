import test from 'node:test'
import assert from 'node:assert'
import { generateOTP, isValidViPhone, maskPhone, createOTPSession, verifyOTP } from '../lib/otp.ts'
import { INVOICE_COLUMNS, MEDICINE_COLUMNS, SUPPLIER_COLUMNS } from '../lib/excel.ts'
import { readFileSync } from 'node:fs'
import { merge3 } from '../lib/merge.ts'
import { buildInvoiceHtml } from '../lib/print.ts'

test('OTP logic: generateOTP creates a 6-digit number', () => {
  const code = generateOTP()
  assert.strictEqual(code.length, 6)
  assert.match(code, /^\d{6}$/)
})

test('OTP logic: isValidViPhone validates Vietnamese phone numbers correctly', () => {
  assert.strictEqual(isValidViPhone('0901234567'), true)
  assert.strictEqual(isValidViPhone('0987654321'), true)
  assert.strictEqual(isValidViPhone('0398889999'), true)
  assert.strictEqual(isValidViPhone('0123456789'), false) // đầu 01 không còn hợp lệ
  assert.strictEqual(isValidViPhone('123456'), false)
  assert.strictEqual(isValidViPhone(''), false)
})

test('OTP logic: maskPhone masks sensitive digits correctly', () => {
  assert.strictEqual(maskPhone('0901234567'), '090****567')
  assert.strictEqual(maskPhone('123'), '***')
})

test('OTP logic: createOTPSession & verifyOTP flow', () => {
  const session = createOTPSession('0901234567')
  assert.strictEqual(session.phone, '0901234567')
  assert.strictEqual(session.attempts, 0)
  assert.ok(session.expiresAt > Date.now())

  // Verify đúng mã
  const resultOk = verifyOTP(session, session.code)
  assert.strictEqual(resultOk, 'ok')

  // Verify sai mã
  const resultWrong = verifyOTP(session, '999999')
  assert.strictEqual(resultWrong, 'wrong')

  // Phiên hết hạn
  const expiredSession = { ...session, expiresAt: Date.now() - 1000 }
  assert.strictEqual(verifyOTP(expiredSession, session.code), 'expired')

  // Quá số lần thử
  const tooManySession = { ...session, attempts: 5 }
  assert.strictEqual(verifyOTP(tooManySession, session.code), 'too-many')
})

test('Excel export columns are properly configured', () => {
  assert.ok(INVOICE_COLUMNS.length >= 7)
  assert.ok(INVOICE_COLUMNS.some(c => c.key === 'id'))
  assert.ok(INVOICE_COLUMNS.some(c => c.key === 'total'))

  assert.ok(MEDICINE_COLUMNS.length >= 6)
  assert.ok(MEDICINE_COLUMNS.some(c => c.key === 'price'))

  assert.ok(SUPPLIER_COLUMNS.length >= 5)
})

test('Seed: tài khoản mẫu ở backend đủ 4 vai trò', () => {
  const users = JSON.parse(readFileSync(new URL('../../../PharmaSoft.Web/Seed/users.json', import.meta.url), 'utf8'))
  assert.strictEqual(users.length, 4)
  const roles = users.map(u => u.role)
  for (const role of ['admin', 'pharmacist', 'warehouse', 'customer']) assert.ok(roles.includes(role), role)
  assert.strictEqual(new Set(users.map(u => u.username)).size, 4)
})

test('Đồng bộ: gộp thay đổi của mình lên dữ liệu mới nhất của server (409)', () => {
  const base = [{ id: 'A', v: 1 }, { id: 'B', v: 1 }, { id: 'C', v: 1 }]
  const local = [{ id: 'A', v: 2 }, { id: 'C', v: 1 }, { id: 'D', v: 1 }]            // sửa A, xóa B, thêm D
  const server = [{ id: 'E', v: 1 }, { id: 'A', v: 1 }, { id: 'B', v: 1 }, { id: 'C', v: 9 }] // người khác thêm E, sửa C
  const merged = merge3(base, local, server)
  assert.deepStrictEqual(merged.map(x => x.id), ['E', 'A', 'C', 'D'])
  assert.strictEqual(merged.find(x => x.id === 'A').v, 2)   // thay đổi của mình được giữ
  assert.strictEqual(merged.find(x => x.id === 'C').v, 9)   // thay đổi của người khác được giữ
})

test('Đồng bộ: dữ liệu không có khóa riêng thì giữ bản của mình', () => {
  assert.deepStrictEqual(merge3({ a: 1 }, { a: 2 }, { a: 3 }), { a: 2 })
  assert.deepStrictEqual(merge3([1, 2], [1, 2, 3], [1]), [1, 2, 3])
})

test('Invoice calculations: item discount and subtotal logic', () => {
  const items = [
    { id: '1', name: 'Thuốc A', price: 100000, quantity: 2, discount: 10 }, // 100k*2*(1-0.1) = 180k
    { id: '2', name: 'Thuốc B', price: 50000, quantity: 1, discount: 0 },    // 50k
  ]
  const total = items.reduce((sum, item) => sum + item.quantity * item.price * (1 - item.discount / 100), 0)
  assert.strictEqual(total, 230000)
})

test('Invoice printing: buildInvoiceHtml produces complete printable HTML with details', () => {
  const invoice = {
    id: 'HD12345678',
    date: '12/11/2026',
    time: '14:00',
    customer: 'Nguyễn Văn A',
    phone: '0901234567',
    employee: 'Dược sĩ B',
    payment: 'Chuyển khoản',
    status: 'Đã thanh toán',
    items: [
      { name: 'Panadol Extra', unit: 'Hộp', price: 42000, quantity: 2, discount: 5 }
    ]
  }
  const html = buildInvoiceHtml(invoice)
  assert.ok(html.includes('HD12345678'))
  assert.ok(html.includes('Nguyễn Văn A'))
  assert.ok(html.includes('Panadol Extra'))
  assert.ok(html.includes('79.800'))
})



import { paginate, pageNumbers } from '../lib/paging.ts'

test('Phân trang: chia 10 dòng/trang và tính STT bắt đầu', () => {
  const rows = Array.from({ length: 23 }, (_, i) => i)
  const p2 = paginate(rows, 2)
  assert.strictEqual(p2.totalPages, 3)
  assert.strictEqual(p2.start, 10)
  assert.deepStrictEqual(p2.items, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
  assert.deepStrictEqual(paginate(rows, 3).items, [20, 21, 22])
})

test('Phân trang: trang vượt quá thì kẹp về trang cuối; rỗng thì 1 trang', () => {
  assert.strictEqual(paginate([1, 2, 3], 5).page, 1)
  assert.strictEqual(paginate(Array.from({ length: 15 }), 9).page, 2)
  const e = paginate([], 1)
  assert.strictEqual(e.totalPages, 1)
  assert.deepStrictEqual(e.items, [])
})

test('Phân trang: rút gọn nút trang khi nhiều trang', () => {
  assert.deepStrictEqual(pageNumbers(1, 5), [1, 2, 3, 4, 5])
  assert.deepStrictEqual(pageNumbers(5, 12), [1, '…', 4, 5, 6, '…', 12])
  assert.deepStrictEqual(pageNumbers(1, 12), [1, 2, '…', 12])
  assert.deepStrictEqual(pageNumbers(12, 12), [1, '…', 11, 12])
})

import { toSheetRows, STOCK_COLUMNS, INVENTORY_DOC_COLUMNS, ACCOUNT_COLUMNS, AUDIT_COLUMNS } from '../lib/excel.ts'

test('Excel: mọi file xuất có cột STT đầu tiên, đánh số 1..n', () => {
  const aoa = toSheetRows([{ key: 'name', label: 'Tên' }], [{ name: 'A' }, { name: 'B' }])
  assert.deepStrictEqual(aoa, [['STT', 'Tên'], [1, 'A'], [2, 'B']])
})

test('Excel: có cột cho Tồn kho, phiếu Kho, Tài khoản, Nhật ký; tài khoản không lộ mật khẩu', () => {
  for (const cols of [STOCK_COLUMNS, INVENTORY_DOC_COLUMNS, ACCOUNT_COLUMNS, AUDIT_COLUMNS]) {
    assert.ok(cols.length >= 4)
    assert.ok(cols.every(c => c.key && c.label))
  }
  assert.ok(!ACCOUNT_COLUMNS.some(c => /pass|token|hash/i.test(c.key)))
})

test('Seed: 12 thuốc đều có ảnh và file ảnh tồn tại', () => {
  const products = JSON.parse(readFileSync(new URL('../../../PharmaSoft.Web/Seed/products.json', import.meta.url), 'utf8'))
  assert.strictEqual(products.length, 12)
  for (const p of products) {
    assert.strictEqual(p.image, `/products/${p.id}.svg`)
    assert.ok(readFileSync(new URL(`../../public${p.image}`, import.meta.url), 'utf8').includes('<svg'))
  }
})

import { warehouseShares } from '../lib/inventory.ts'

test('Kho: tỷ lệ tồn theo kho tính từ dữ liệu, tổng đúng 100%', () => {
  const s = warehouseShares([
    { warehouse: 'Kho trung tâm', quantity: 438 }, { warehouse: 'Kho chi nhánh 02', quantity: 67 }, { warehouse: 'Kho cách ly', quantity: 24 },
  ])
  assert.deepStrictEqual(s.map(x => x.name), ['Kho trung tâm', 'Kho chi nhánh 02', 'Kho cách ly'])
  assert.deepStrictEqual(s.map(x => x.pct), [83, 13, 4])
  assert.strictEqual(s.reduce((a, b) => a + b.pct, 0), 100)
  assert.deepStrictEqual(warehouseShares([]), [])
})

import { chatSide } from '../lib/chat.ts'

test('Chat dược sĩ: tin của người đang xem nằm bên phải, tin người kia bên trái', () => {
  // Khách hàng xem: tin khách gửi là của mình
  assert.strictEqual(chatSide('customer', 'customer'), 'mine')
  assert.strictEqual(chatSide('doctor', 'customer'), 'theirs')
  // Dược sĩ xem: tin dược sĩ trả lời là của mình
  assert.strictEqual(chatSide('doctor', 'doctor'), 'mine')
  assert.strictEqual(chatSide('customer', 'doctor'), 'theirs')
})
