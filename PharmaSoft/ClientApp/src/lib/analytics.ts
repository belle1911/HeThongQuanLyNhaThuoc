/**
 * Tính số liệu thống kê từ dữ liệu thật trên máy chủ (đơn hàng, hóa đơn, sản phẩm, kho...).
 * Dùng chung cho Dashboard và Báo cáo – Thống kê, thay cho các con số viết cứng trước đây.
 */
import { deriveStatus, type DemoOrder, type DemoProduct } from '@/components/pharmasoft/DemoCommerce'

export type Period = 'Hôm nay' | 'Hôm qua' | '7 ngày qua' | '30 ngày qua' | 'Tháng này' | 'Quý này' | 'Tùy chọn'
export type Range = { from: Date; to: Date }   // to: không bao gồm (nửa mở)

export type SaleLine = { productId: string; name: string; category: string; quantity: number; revenue: number; cost: number }
export type Sale = {
  id: string; date: Date; customer: string; phone: string; employee: string; total: number; cost: number
  status: string; paid: boolean; channel: 'Online' | 'Tại quầy'; lines: SaleLine[]; source: 'order' | 'invoice'; raw: unknown
}

export type InvoiceRecord = { id: string; date: string; time: string; customer: string; phone: string; employee: string; payment: string; status: string; items: Array<{ id: string; name: string; unit: string; quantity: number; price: number; discount: number; returned?: number }>; order?: DemoOrder }
export type ReceiptRecord = { id: string; supplier: string; employee?: string; date: string; medicine: string; batch?: string; quantity: number; price: number; status: string; expiry?: string; manufactured?: string }
export type IssueRecord = { id: string; date: string; medicine?: string; batch?: string; quantity?: number; reason?: string; destination?: string; status: string; employee?: string }
export type ReturnRecord = { id: string; invoiceId: string; date: string; customer: string; medicine: string; quantity: number; refund: number; status: string }
export type StockRecord = { id: string; name: string; batch: string; warehouse: string; quantity: number; minimum?: number; expiry: string; price: number; status: string }
export type PartnerRecord = { id: string; name: string; phone: string; level?: string; points?: number; status: string; contact?: string }

const DAY = 86400000
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
export const money = (v: number) => `${Math.round(v).toLocaleString('vi-VN')} VNĐ`
export const shortMoney = (v: number) => Math.abs(v) >= 1e9 ? `${(v / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} tỷ` : Math.abs(v) >= 1e6 ? `${(v / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}tr` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}k` : String(Math.round(v))
export const fmtDate = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
export const fmtFullDate = (d: Date) => `${fmtDate(d)}/${d.getFullYear()}`
const fmtTime = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

/** Đọc ngày giờ dạng "HH:mm:ss dd/MM/yyyy", "dd/MM/yyyy" hoặc "dd/MM/yyyy, HH:mm". */
export function parseDateTime(value: string, time?: string): Date | null {
  const d = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(value || '')
  if (!d) return null
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(time || value || '')
  return new Date(+d[3], +d[2] - 1, +d[1], t ? +t[1] : 0, t ? +t[2] : 0, t && t[3] ? +t[3] : 0)
}

export function rangeOf(period: Period, custom?: { from: string; to: string }, now = new Date()): Range {
  const today = startOfDay(now)
  switch (period) {
    case 'Hôm nay': return { from: today, to: addDays(today, 1) }
    case 'Hôm qua': return { from: addDays(today, -1), to: today }
    case '7 ngày qua': return { from: addDays(today, -6), to: addDays(today, 1) }
    case '30 ngày qua': return { from: addDays(today, -29), to: addDays(today, 1) }
    case 'Tháng này': return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: addDays(today, 1) }
    case 'Quý này': return { from: new Date(today.getFullYear(), Math.floor(today.getMonth() / 3) * 3, 1), to: addDays(today, 1) }
    case 'Tùy chọn': {
      const from = custom?.from ? new Date(custom.from + 'T00:00:00') : addDays(today, -29)
      const to = custom?.to ? addDays(new Date(custom.to + 'T00:00:00'), 1) : addDays(today, 1)
      return from < to ? { from, to } : { from: to, to: addDays(from, 1) }
    }
  }
}
/** Kỳ liền trước có cùng độ dài, để so sánh tăng/giảm. */
export const previousRange = (r: Range): Range => ({ from: new Date(r.from.getTime() - (r.to.getTime() - r.from.getTime())), to: r.from })
export const inRange = (d: Date | null, r: Range) => !!d && d >= r.from && d < r.to
export const daysOf = (r: Range) => Math.max(1, Math.round((r.to.getTime() - r.from.getTime()) / DAY))

const CANCELLED = ['Đã hủy', 'Bản nháp', 'Đơn đã hủy']
const isPaidStatus = (s: string) => s === 'Đã thanh toán' || s === 'Hoàn tiền một phần'

/** Gộp đơn hàng (online + POS) và hóa đơn lẻ thành danh sách giao dịch bán hàng; bỏ đơn đã hủy / bản nháp / đã hoàn tiền toàn bộ. */
export function buildSales(orders: DemoOrder[], invoices: InvoiceRecord[], products: DemoProduct[]): Sale[] {
  const byId = new Map(products.map(p => [p.id, p]))
  const byName = new Map(products.map(p => [p.name.trim().toLowerCase(), p]))
  const productOf = (id: string, name: string) => byId.get(id) || byName.get(name.trim().toLowerCase())
  const sales: Sale[] = []
  const orderInvoiceIds = new Set<string>()
  for (const o of orders) {
    orderInvoiceIds.add(o.invoiceId)
    if (CANCELLED.includes(o.orderStatus) || o.paymentStatus === 'Đã hoàn tiền') continue
    const date = parseDateTime(o.createdAt)
    if (!date) continue
    const lines = o.items.map(i => { const p = productOf(i.productId, i.name); return { productId: i.productId, name: i.name, category: p?.category || 'Khác', quantity: i.quantity, revenue: i.lineTotal, cost: (p?.purchase || 0) * i.quantity } })
    sales.push({ id: o.invoiceId || o.id, date, customer: o.customerName, phone: o.phone, employee: o.employee || 'Bán online', total: o.total, cost: lines.reduce((s, l) => s + l.cost, 0), status: o.paymentStatus, paid: isPaidStatus(o.paymentStatus), channel: o.employee ? 'Tại quầy' : 'Online', lines, source: 'order', raw: o })
  }
  for (const inv of invoices) {
    if (orderInvoiceIds.has(inv.id) || inv.order || CANCELLED.includes(inv.status) || inv.status === 'Đã hoàn tiền') continue
    const date = parseDateTime(inv.date, inv.time)
    if (!date) continue
    const lines = inv.items.map(i => { const p = productOf(i.id, i.name); const qty = i.quantity - (i.returned || 0); return { productId: i.id, name: i.name, category: p?.category || 'Khác', quantity: qty, revenue: Math.round(qty * i.price * (1 - (i.discount || 0) / 100)), cost: (p?.purchase || 0) * qty } })
    sales.push({ id: inv.id, date, customer: inv.customer, phone: inv.phone, employee: inv.employee, total: lines.reduce((s, l) => s + l.revenue, 0), cost: lines.reduce((s, l) => s + l.cost, 0), status: inv.status, paid: isPaidStatus(inv.status), channel: 'Tại quầy', lines, source: 'invoice', raw: inv })
  }
  return sales.sort((a, b) => b.date.getTime() - a.date.getTime())
}

export type Summary = { revenue: number; cost: number; profit: number; count: number; quantity: number; avg: number; customers: number }
export function summarize(sales: Sale[]): Summary {
  const revenue = sales.reduce((s, x) => s + x.total, 0)
  const cost = sales.reduce((s, x) => s + x.cost, 0)
  return { revenue, cost, profit: revenue - cost, count: sales.length, quantity: sales.reduce((s, x) => s + x.lines.reduce((q, l) => q + l.quantity, 0), 0), avg: sales.length ? revenue / sales.length : 0, customers: new Set(sales.map(s => (s.phone || '').replace(/\D/g, '') || s.customer)).size }
}
export const salesIn = (sales: Sale[], r: Range) => sales.filter(s => inRange(s.date, r))

/** Phần trăm thay đổi so với kỳ trước, dạng "+12,5%". */
export function change(current: number, previous: number): { text: string; positive: boolean } {
  if (!previous) return { text: current ? 'mới phát sinh' : '0%', positive: current >= 0 }
  const pct = (current - previous) / Math.abs(previous) * 100
  return { text: `${pct >= 0 ? '+' : ''}${pct.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`, positive: pct >= 0 }
}

/** Doanh thu theo từng ngày trong khoảng (tối đa 31 điểm; dài hơn thì gộp theo tuần). */
export function dailySeries(sales: Sale[], r: Range): { label: string; value: number; from: Date }[] {
  const days = daysOf(r)
  const step = days > 31 ? 7 : 1
  const points: { label: string; value: number; from: Date }[] = []
  for (let d = new Date(r.from); d < r.to; d = addDays(d, step)) {
    const end = addDays(d, step) < r.to ? addDays(d, step) : r.to
    points.push({ label: fmtDate(d), value: salesIn(sales, { from: d, to: end }).reduce((s, x) => s + x.total, 0), from: new Date(d) })
  }
  return points
}

export function monthlySeries(sales: Sale[], months = 6, now = new Date()): { label: string; value: number; profit: number }[] {
  const out = []
  for (let i = months - 1; i >= 0; i--) {
    const from = new Date(now.getFullYear(), now.getMonth() - i, 1), to = new Date(now.getFullYear(), now.getMonth() - i + 1, 1)
    const s = summarize(salesIn(sales, { from, to }))
    out.push({ label: `T${from.getMonth() + 1}/${String(from.getFullYear()).slice(2)}`, value: s.revenue, profit: s.profit })
  }
  return out
}

export function weeklySeries(sales: Sale[], weeks = 4, now = new Date()): { label: string; revenue: number; profit: number; count: number; from: Date; to: Date }[] {
  const end = addDays(startOfDay(now), 1)
  const out = []
  for (let i = weeks - 1; i >= 0; i--) {
    const to = addDays(end, -7 * i), from = addDays(to, -7)
    const s = summarize(salesIn(sales, { from, to }))
    out.push({ label: `${fmtDate(from)}–${fmtDate(addDays(to, -1))}`, revenue: s.revenue, profit: s.profit, count: s.count, from, to })
  }
  return out
}

export type ProductStat = { productId: string; name: string; category: string; quantity: number; revenue: number; cost: number; profit: number; orders: number }
export function productStats(sales: Sale[]): ProductStat[] {
  const map = new Map<string, ProductStat>()
  for (const s of sales) for (const l of s.lines) {
    const key = l.productId || l.name
    const cur = map.get(key) || { productId: l.productId, name: l.name, category: l.category, quantity: 0, revenue: 0, cost: 0, profit: 0, orders: 0 }
    cur.quantity += l.quantity; cur.revenue += l.revenue; cur.cost += l.cost; cur.profit = cur.revenue - cur.cost; cur.orders++
    map.set(key, cur)
  }
  return [...map.values()].sort((a, b) => b.quantity - a.quantity)
}

export function categoryStats(sales: Sale[]): { label: string; revenue: number; profit: number }[] {
  const map = new Map<string, { revenue: number; profit: number }>()
  for (const s of sales) for (const l of s.lines) {
    const cur = map.get(l.category) || { revenue: 0, profit: 0 }
    cur.revenue += l.revenue; cur.profit += l.revenue - l.cost
    map.set(l.category, cur)
  }
  return [...map.entries()].map(([label, v]) => ({ label, ...v })).sort((a, b) => b.revenue - a.revenue)
}

export function employeeStats(sales: Sale[]): { name: string; orders: number; revenue: number }[] {
  const map = new Map<string, { orders: number; revenue: number }>()
  for (const s of sales) { const cur = map.get(s.employee) || { orders: 0, revenue: 0 }; cur.orders++; cur.revenue += s.total; map.set(s.employee, cur) }
  return [...map.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.revenue - a.revenue)
}

export function customerStats(sales: Sale[]): { key: string; name: string; phone: string; orders: number; total: number }[] {
  const map = new Map<string, { name: string; phone: string; orders: number; total: number }>()
  for (const s of sales) {
    const key = (s.phone || '').replace(/\D/g, '') || s.customer
    if (!key || s.customer === 'Khách lẻ') continue
    const cur = map.get(key) || { name: s.customer, phone: s.phone, orders: 0, total: 0 }
    cur.orders++; cur.total += s.total; map.set(key, cur)
  }
  return [...map.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => b.total - a.total)
}

/** Tình trạng tồn kho theo sản phẩm. */
export function inventoryStatus(products: DemoProduct[]) {
  const status = products.map(p => ({ product: p, status: deriveStatus(p) }))
  // Sắp hết hàng: còn hạn, còn tồn nhưng dưới mức tối thiểu (kể cả thuốc đồng thời sắp hết hạn)
  const low = status.filter(x => x.status !== 'Đã hết hạn' && x.product.stock > 0 && x.product.stock < x.product.minimum).length
  const out = status.filter(x => x.status === 'Hết hàng').length
  const inStock = status.length - low - out - status.filter(x => x.status === 'Đã hết hạn').length
  const near = status.filter(x => x.status === 'Sắp hết hạn').length
  const expired = status.filter(x => x.status === 'Đã hết hạn').length
  const value = products.reduce((s, p) => s + Math.max(0, p.stock) * (p.purchase || 0), 0)
  const quantity = products.reduce((s, p) => s + Math.max(0, p.stock), 0)
  return { status, inStock, low, out, near, expired, value, quantity, total: products.length }
}

/** Đường cong SVG (viewBox width × height) cho chuỗi giá trị; max chung để 2 đường so sánh được. */
export function linePath(values: number[], width: number, height: number, max: number, padTop = 12): { line: string; area: string; points: [number, number][] } {
  if (!values.length) return { line: '', area: '', points: [] }
  const step = values.length > 1 ? width / (values.length - 1) : 0
  const points = values.map((v, i) => [Math.round(i * step), Math.round(height - (max ? v / max : 0) * (height - padTop))] as [number, number])
  const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ')
  return { line, area: `${line} L${points[points.length - 1][0]} ${height} L0 ${height}Z`, points }
}

/** Nền donut (conic-gradient) theo tỷ trọng. */
export function conic(parts: { value: number; color: string }[]): string {
  const total = parts.reduce((s, p) => s + p.value, 0)
  if (!total) return 'conic-gradient(#e6ebe8 0 100%)'
  let acc = 0
  return `conic-gradient(${parts.map(p => { const from = acc; acc += p.value / total * 100; return `${p.color} ${from}% ${acc}%` }).join(', ')})`
}

export const relativeTime = (d: Date, now = new Date()) => {
  const diff = now.getTime() - d.getTime()
  if (diff < 0) return fmtTime(d)
  if (startOfDay(d).getTime() === startOfDay(now).getTime()) return fmtTime(d)
  if (startOfDay(d).getTime() === addDays(startOfDay(now), -1).getTime()) return 'Hôm qua'
  return fmtFullDate(d)
}
