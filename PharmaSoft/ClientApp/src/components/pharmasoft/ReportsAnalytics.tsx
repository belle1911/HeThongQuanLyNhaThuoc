import { useMemo, useState } from 'react'
import { Badge, Button, Icon, IconName } from './App'
import { PieChart, PieSegment } from './charts/PieChart'
import { BarChart, BarItem } from './charts/BarChart'
import { useDemoCommerce } from './DemoCommerce'
import { useCollection } from '@/lib/persist'
import { exportToExcel } from '@/lib/excel'
import { printReportStatement } from '@/lib/print'
import { monthStartISO, todayISO } from '@/lib/today'
import {
  addDays, buildSales, categoryStats, change, customerStats, dailySeries, employeeStats, inRange, inventoryStatus, linePath, money,
  parseDateTime, previousRange, productStats, rangeOf, salesIn, shortMoney, summarize,
  type InvoiceRecord, type IssueRecord, type PartnerRecord, type Period, type Range, type ReceiptRecord, type ReturnRecord, type Sale, type StockRecord,
} from '@/lib/analytics'

/** Báo cáo – Thống kê: tính trực tiếp từ dữ liệu trên máy chủ theo kỳ đã chọn. */

type ReportGroup = 'revenue' | 'profit' | 'inventory' | 'sales' | 'suppliers' | 'customers'
type Detail = { title: string; value: string; description: string; extra?: [string, string][] }
type Table = { title: string; subtitle: string; headers: string[]; rows: string[][] }

const groups: { id: ReportGroup; label: string; icon: IconName; items: string[] }[] = [
  { id: 'revenue', label: 'Doanh thu', icon: 'activity', items: ['Theo ngày', 'Theo tuần', 'Theo tháng', 'So sánh doanh thu'] },
  { id: 'profit', label: 'Lợi nhuận', icon: 'chart', items: ['Tổng quan lợi nhuận', 'Theo thuốc', 'Theo danh mục'] },
  { id: 'inventory', label: 'Tồn kho', icon: 'archive', items: ['Tồn kho hiện tại', 'Định giá tồn kho', 'Sắp hết hàng', 'Hạn sử dụng'] },
  { id: 'sales', label: 'Bán hàng', icon: 'cart', items: ['Thuốc bán chạy', 'Thuốc bán chậm', 'Theo nhân viên', 'Hủy & trả hàng'] },
  { id: 'suppliers', label: 'Nhà cung cấp', icon: 'truck', items: ['Giá trị mua hàng', 'Lịch sử nhập hàng'] },
  { id: 'customers', label: 'Khách hàng', icon: 'customers', items: ['Khách hàng hàng đầu', 'Thống kê thành viên'] },
]
const periods: Period[] = ['Hôm nay', '7 ngày qua', '30 ngày qua', 'Tháng này', 'Quý này', 'Tùy chọn']
const COLORS = ['#16834a', '#3b82f6', '#f59e0b', '#8b5cf6', '#94a3b8', '#ef4444']
const pct = (a: number, b: number) => b ? `${(a / b * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%` : '0%'

export function ReportsAnalytics() {
  const { products, orders } = useDemoCommerce()
  const invoices = useCollection<InvoiceRecord[]>('invoices', [])
  const returns = useCollection<ReturnRecord[]>('returns', [])
  const receipts = useCollection<ReceiptRecord[]>('inventory-receipts', [])
  const issues = useCollection<IssueRecord[]>('inventory-issues', [])
  const stock = useCollection<StockRecord[]>('inventory-stock', [])
  const suppliers = useCollection<PartnerRecord[]>('partners-supplier', [])
  const customers = useCollection<PartnerRecord[]>('partners-customer', [])
  const [group, setGroup] = useState<ReportGroup>('revenue')
  const [report, setReport] = useState('Theo ngày')
  const [period, setPeriod] = useState<Period>('30 ngày qua')
  const [customDraft, setCustomDraft] = useState({ from: monthStartISO(), to: todayISO() })
  const [custom, setCustom] = useState(customDraft)
  const [query, setQuery] = useState('')
  const [detail, setDetail] = useState<Detail | null>(null)
  const [toast, setToast] = useState('')

  const sales = useMemo(() => buildSales(orders, invoices, products), [orders, invoices, products])
  const range = useMemo(() => rangeOf(period, custom), [period, custom])
  const prev = useMemo(() => previousRange(range), [range])
  const inPeriod = useMemo(() => salesIn(sales, range), [sales, range])
  const inPrev = useMemo(() => salesIn(sales, prev), [sales, prev])
  const ctx: Ctx = { sales, inPeriod, inPrev, range, prev, products, returns, receipts, issues, stock, suppliers, customers, orders, report }
  const view = useMemo(() => buildView(group, ctx), [group, sales, inPeriod, inPrev, range, products, returns, receipts, issues, stock, suppliers, customers, orders, report])

  const notify = (text: string) => { setToast(text); window.setTimeout(() => setToast(''), 3000) }
  const currentGroup = groups.find(g => g.id === group)!
  function selectGroup(id: ReportGroup, item: string) { setGroup(id); setReport(item); setQuery('') }
  const periodLabel = period === 'Tùy chọn' ? `${new Date(custom.from).toLocaleDateString('vi-VN')} – ${new Date(custom.to).toLocaleDateString('vi-VN')}` : period
  function exportExcel() {
    const cols = view.table.headers.map((label, i) => ({ key: `c${i}`, label, width: i === 0 ? 32 : 18 }))
    exportToExcel(cols, view.table.rows.map(r => Object.fromEntries(r.map((v, i) => [`c${i}`, v]))), `bao-cao-${group}-${todayISO()}`)
    notify('Đang tải file Excel báo cáo...')
  }
  function print() {
    printReportStatement({ title: `BÁO CÁO ${currentGroup.label.toUpperCase()} — ${report.toUpperCase()}`, subtitle: `Số liệu từ hệ thống PHARMASOFT, kỳ ${periodLabel}`, period: periodLabel, headers: view.table.headers, rows: view.table.rows })
  }

  return <div className="reports-module">
    <div className="reports-shell">
      <aside className="report-nav card"><div className="report-nav-title"><strong>Danh mục báo cáo</strong><small>Chọn loại báo cáo cần xem</small></div>{groups.map(g => <div className="report-nav-group" key={g.id}><button className={group === g.id ? 'active' : ''} onClick={() => selectGroup(g.id, g.items[0])}><span><Icon name={g.icon} /></span><strong>{g.label}</strong><Icon name="chevron" size={13} /></button>{group === g.id && <div>{g.items.map(item => <button key={item} className={report === item ? 'active' : ''} onClick={() => setReport(item)}>{item}</button>)}</div>}</div>)}</aside>
      <main className="report-content">
        <section className="card report-controls"><div><span className="report-heading-icon"><Icon name={currentGroup.icon} /></span><div><h2>Báo cáo {currentGroup.label.toLowerCase()}</h2><p>{report} • {periodLabel} • {inPeriod.length} giao dịch</p></div></div><div className="report-export-actions"><Button variant="secondary" icon="download" onClick={exportExcel}>Excel</Button><Button variant="secondary" icon="file" onClick={print}>PDF</Button><Button variant="secondary" icon="invoice" onClick={print}>In báo cáo</Button></div></section>
        <section className="card report-date-filter"><div className="period-tabs">{periods.map(p => <button key={p} className={period === p ? 'active' : ''} onClick={() => setPeriod(p)}>{p === 'Tùy chọn' && <Icon name="calendar" size={13} />} {p}</button>)}</div>{period === 'Tùy chọn' && <div className="report-custom-dates"><input type="date" value={customDraft.from} onChange={e => setCustomDraft({ ...customDraft, from: e.target.value })} /><span>đến</span><input type="date" value={customDraft.to} onChange={e => setCustomDraft({ ...customDraft, to: e.target.value })} /><Button onClick={() => setCustom(customDraft)}>Áp dụng</Button></div>}</section>
        <MetricStrip items={view.metrics} onDetail={setDetail} />
        {view.charts(setDetail)}
        <ReportTable table={view.table} query={query} setQuery={setQuery} onDetail={setDetail} />
      </main>
    </div>
    {detail && <div className="dialog-layer"><section className="dialog report-drill-dialog"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT SỐ LIỆU</div><h2>{detail.title}</h2><p>Kỳ báo cáo: {periodLabel}</p></div><button className="icon-button" onClick={() => setDetail(null)}><Icon name="close" /></button></div><div className="drill-value"><span><Icon name={currentGroup.icon} /></span><small>GIÁ TRỊ GHI NHẬN</small><strong>{detail.value}</strong><p>{detail.description}</p></div>{detail.extra && <div className="drill-breakdown">{detail.extra.map(([k, v]) => <div key={k}><span>{k}</span><strong>{v}</strong></div>)}</div>}<div className="dialog__footer report-footer"><Button variant="secondary" onClick={() => setDetail(null)}>Đóng</Button></div></section></div>}
    {toast && <div className="toast"><span><Icon name="check" /></span><div><strong>{toast}</strong><small>Tệp chứa đúng dữ liệu đang hiển thị.</small></div><button onClick={() => setToast('')}><Icon name="close" /></button></div>}
  </div>
}

type Ctx = { sales: Sale[]; inPeriod: Sale[]; inPrev: Sale[]; range: Range; prev: Range; products: ReturnType<typeof useDemoCommerce>['products']; orders: ReturnType<typeof useDemoCommerce>['orders']; returns: ReturnRecord[]; receipts: ReceiptRecord[]; issues: IssueRecord[]; stock: StockRecord[]; suppliers: PartnerRecord[]; customers: PartnerRecord[]; report: string }
type MetricItem = [string, string, { text: string; positive: boolean } | string, IconName]
type View = { metrics: MetricItem[]; charts: (onDetail: (d: Detail) => void) => JSX.Element; table: Table }

function buildView(group: ReportGroup, c: Ctx): View {
  const cur = summarize(c.inPeriod), old = summarize(c.inPrev)
  if (group === 'revenue') {
    const refunds = c.returns.filter(r => r.status !== 'Đã từ chối' && inRange(parseDateTime(r.date), c.range))
    const refundTotal = refunds.reduce((s, r) => s + r.refund, 0)
    const series = dailySeries(c.sales, c.range), prevSeries = dailySeries(c.sales, c.prev)
    const max = Math.max(1, ...series.map(p => p.value), ...prevSeries.map(p => p.value))
    const main = linePath(series.map(p => p.value), 800, 230, max), second = linePath(prevSeries.map(p => p.value), 800, 230, max)
    const cats = categoryStats(c.inPeriod).slice(0, 6)
    const bars: BarItem[] = cats.map((x, i) => ({ label: x.label.length > 12 ? x.label.slice(0, 11) + '…' : x.label, value: Math.round(x.revenue / 1e4) / 100, color: COLORS[i % COLORS.length] }))
    const buckets = c.report === 'Theo tháng' ? monthBuckets(c.range) : c.report === 'Theo tuần' || c.report === 'So sánh doanh thu' ? weekBuckets(c.range) : dayBuckets(c.range)
    const rows = buckets.map(b => { const s = summarize(salesIn(c.sales, b)); const p = summarize(salesIn(c.sales, previousRange(b))); return [b.label, money(s.revenue), String(s.count), money(s.avg), change(s.revenue, p.revenue).text] })
    const xLabels = series.filter((_, i) => series.length <= 8 || i % Math.ceil(series.length / 7) === 0)
    return {
      metrics: [['Doanh thu', money(cur.revenue), change(cur.revenue, old.revenue), 'activity'], ['Tổng đơn hàng', cur.count.toLocaleString('vi-VN'), change(cur.count, old.count), 'invoice'], ['Giá trị đơn trung bình', money(cur.avg), change(cur.avg, old.avg), 'cart'], ['Hoàn tiền trả hàng', money(refundTotal), `${refunds.length} phiếu`, 'archive']],
      charts: onDetail => <section className="report-chart-grid"><div className="card report-main-chart"><div className="report-card-heading"><div><h2>Xu hướng doanh thu</h2><p>So sánh với kỳ liền trước cùng độ dài</p></div><div className="chart-legend"><span><i className="green" />Kỳ này</span><span><i className="gray" />Kỳ trước</span></div></div><div className="report-line-chart"><div className="report-y">{[1, .75, .5, .25, 0].map(f => <span key={f}>{max > 1 ? shortMoney(max * f) : '0'}</span>)}</div><div className="report-plot"><i /><i /><i /><i /><i /><svg viewBox="0 0 800 230" preserveAspectRatio="none"><defs><linearGradient id="reportArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#16834a" stopOpacity=".22" /><stop offset="1" stopColor="#16834a" stopOpacity="0" /></linearGradient></defs><path className="area" d={main.area} /><path className="secondary" d={second.line} /><path className="primary" d={main.line} /></svg><div className="report-x">{xLabels.map(x => <span key={x.label}>{x.label}</span>)}</div></div></div></div><div className="card comparison-panel"><div className="report-card-heading"><div><h2>Doanh thu theo danh mục</h2><p>Đơn vị: triệu VNĐ • nhấn cột để xem chi tiết</p></div></div>{bars.length ? <BarChart bars={bars} height={160} unit="tr" onClick={bar => { const x = cats.find(k => k.label.startsWith(bar.label.replace('…', ''))); if (x) onDetail({ title: x.label, value: money(x.revenue), description: `Doanh thu danh mục ${x.label} trong kỳ.`, extra: [['Tỷ trọng', pct(x.revenue, cur.revenue)], ['Lợi nhuận gộp', money(x.profit)]] }) }} /> : <Empty />}</div></section>,
      table: { title: 'Doanh thu theo kỳ', subtitle: c.report === 'Theo tháng' ? 'Tổng hợp theo tháng' : c.report === 'Theo ngày' ? 'Tổng hợp theo ngày' : 'Tổng hợp theo tuần', headers: ['THỜI GIAN', 'DOANH THU', 'ĐƠN HÀNG', 'TRUNG BÌNH / ĐƠN', 'SO VỚI KỲ TRƯỚC'], rows: rows.reverse() },
    }
  }
  if (group === 'profit') {
    const items = productStats(c.inPeriod).sort((a, b) => b.profit - a.profit)
    const cats = categoryStats(c.inPeriod).filter(x => x.profit > 0)
    const segments: PieSegment[] = cats.slice(0, 5).map((x, i) => ({ label: x.label, value: Math.round(x.profit), color: COLORS[i] }))
    const rows = c.report === 'Theo danh mục'
      ? categoryStats(c.inPeriod).map(x => [x.label, '—', money(x.revenue), money(x.revenue - x.profit), money(x.profit), pct(x.profit, x.revenue)])
      : items.map(x => [x.name, x.quantity.toLocaleString('vi-VN'), money(x.revenue), money(x.cost), money(x.profit), pct(x.profit, x.revenue)])
    const max = Math.max(1, cur.revenue)
    return {
      metrics: [['Tổng doanh thu', money(cur.revenue), change(cur.revenue, old.revenue), 'activity'], ['Tổng giá vốn', money(cur.cost), change(cur.cost, old.cost), 'archive'], ['Lợi nhuận gộp', money(cur.profit), change(cur.profit, old.profit), 'chart'], ['Biên lợi nhuận', pct(cur.profit, cur.revenue), `kỳ trước ${pct(old.profit, old.revenue)}`, 'percent']],
      charts: onDetail => <section className="report-chart-grid"><div className="card profit-waterfall"><div className="report-card-heading"><div><h2>Cơ cấu lợi nhuận</h2><p>Doanh thu, giá vốn (theo giá nhập) và lợi nhuận gộp</p></div></div><div className="profit-bars">{([['Doanh thu', cur.revenue, 'green'], ['Giá vốn', cur.cost, 'red'], ['Lợi nhuận', cur.profit, 'blue']] as [string, number, string][]).map(x => <button key={x[0]} onClick={() => onDetail({ title: x[0], value: money(x[1]), description: 'Thành phần cấu thành lợi nhuận gộp trong kỳ.' })}><strong>{shortMoney(x[1])}</strong><i className={x[2]} style={{ height: `${Math.max(2, Math.max(0, x[1]) / max * 100)}%` }} /><span>{x[0]}</span></button>)}</div></div><div className="card category-profit"><div className="report-card-heading"><div><h2>Lợi nhuận theo danh mục</h2><p>Nhấn vào phần tròn để xem chi tiết</p></div></div><div style={{ padding: '8px 16px' }}>{segments.length ? <PieChart segments={segments} size={150} centerLabel="Lợi nhuận" centerValue={shortMoney(cur.profit)} onClick={seg => onDetail({ title: seg.label, value: money(seg.value), description: `Lợi nhuận gộp danh mục ${seg.label}.`, extra: [['Tỷ trọng', pct(seg.value, cur.profit)]] })} /> : <Empty />}</div></div></section>,
      table: { title: c.report === 'Theo danh mục' ? 'Lợi nhuận theo danh mục' : 'Lợi nhuận theo thuốc', subtitle: 'Xếp hạng theo lợi nhuận gộp trong kỳ', headers: [c.report === 'Theo danh mục' ? 'DANH MỤC' : 'THUỐC', 'SỐ LƯỢNG BÁN', 'DOANH THU', 'GIÁ VỐN', 'LỢI NHUẬN', 'BIÊN LN'], rows },
    }
  }
  if (group === 'inventory') {
    const inv = inventoryStatus(c.products)
    const lots = c.stock.map(s => ({ ...s, exp: parseDateTime(s.expiry) }))
    const today = new Date()
    const nearLots = lots.filter(l => l.exp && l.exp >= today && l.exp.getTime() - today.getTime() <= 90 * 86400000).length
    const expiredLots = lots.filter(l => l.exp && l.exp < today).length
    const monthsBack = [5, 4, 3, 2, 1, 0].map(i => { const from = new Date(today.getFullYear(), today.getMonth() - i, 1), to = new Date(today.getFullYear(), today.getMonth() - i + 1, 1); return { label: `T${from.getMonth() + 1}`, in: c.receipts.filter(r => r.status === 'Đã nhập kho' && inRange(parseDateTime(r.date), { from, to })).reduce((s, r) => s + r.quantity * r.price, 0), out: summarize(salesIn(c.sales, { from, to })).cost } })
    const mMax = Math.max(1, ...monthsBack.map(m => Math.max(m.in, m.out)))
    let list = inv.status
    if (c.report === 'Sắp hết hàng') list = list.filter(x => ['Sắp hết', 'Hết hàng'].includes(x.status))
    if (c.report === 'Hạn sử dụng') list = list.filter(x => ['Sắp hết hạn', 'Đã hết hạn'].includes(x.status))
    if (c.report === 'Định giá tồn kho') list = [...list].sort((a, b) => b.product.stock * b.product.purchase - a.product.stock * a.product.purchase)
    const rows = list.map(({ product: p, status }) => [p.name, `${p.stock} ${p.unit}`, money(Math.max(0, p.stock) * (p.purchase || 0)), status, p.expiry])
    const segments: PieSegment[] = [{ label: 'Còn hàng', value: inv.inStock, color: '#16834a' }, { label: 'Sắp hết', value: inv.low, color: '#f59e0b' }, { label: 'Hết hàng / hết hạn', value: inv.out + inv.expired, color: '#ef4444' }].filter(s => s.value > 0)
    return {
      metrics: [['Giá trị tồn kho (giá nhập)', money(inv.value), `${inv.total} sản phẩm`, 'activity'], ['Tổng số lượng', `${inv.quantity.toLocaleString('vi-VN')} đơn vị`, `${c.stock.length} lô`, 'package'], ['Sắp hết / hết hàng', `${inv.low + inv.out} sản phẩm`, `${inv.out} đã hết`, 'archive'], ['Lô sắp / đã hết hạn', `${nearLots + expiredLots} lô`, `${expiredLots} đã hết hạn`, 'calendar']],
      charts: onDetail => <section className="report-chart-grid"><div className="card inventory-value-chart"><div className="report-card-heading"><div><h2>Giá trị nhập – xuất kho</h2><p>Nhập: phiếu nhập đã duyệt • Xuất: giá vốn hàng bán</p></div></div><div className="inventory-movement-bars">{monthsBack.map(m => <button key={m.label} onClick={() => onDetail({ title: `Tháng ${m.label.slice(1)}`, value: money(m.in), description: 'Giá trị nhập kho trong tháng.', extra: [['Giá vốn xuất bán', money(m.out)], ['Chênh lệch', money(m.in - m.out)]] })}><div><i className="in" style={{ height: `${Math.max(2, m.in / mMax * 100)}%` }} /><i className="out" style={{ height: `${Math.max(2, m.out / mMax * 100)}%` }} /></div><span>{m.label}</span></button>)}</div><div className="chart-legend centered"><span><i className="green" />Nhập kho</span><span><i className="blue" />Xuất bán</span></div></div><div className="card inventory-status-report"><div className="report-card-heading"><div><h2>Trạng thái tồn kho</h2><p>Nhấn vào phần tròn xem chi tiết</p></div></div><div style={{ padding: '8px 16px' }}>{segments.length ? <PieChart segments={segments} size={150} centerLabel="Ổn định" centerValue={pct(inv.inStock, inv.total)} onClick={seg => onDetail({ title: seg.label, value: `${seg.value} sản phẩm`, description: `Số sản phẩm ở trạng thái ${seg.label.toLowerCase()}.` })} /> : <Empty />}</div></div></section>,
      table: { title: c.report, subtitle: 'Tồn kho và hạn sử dụng theo sản phẩm (giá trị tính theo giá nhập)', headers: ['THUỐC', 'TỒN KHO', 'GIÁ TRỊ', 'TRẠNG THÁI', 'HẠN GẦN NHẤT'], rows },
    }
  }
  if (group === 'sales') {
    const items = productStats(c.inPeriod)
    const cancelled = c.orders.filter(o => o.orderStatus === 'Đã hủy' && inRange(parseDateTime(o.createdAt), c.range))
    const returned = c.returns.filter(r => r.status !== 'Đã từ chối' && inRange(parseDateTime(r.date), c.range))
    const rankMax = Math.max(1, ...items.slice(0, 10).map(i => i.quantity))
    let table: Table
    if (c.report === 'Theo nhân viên') table = { title: 'Doanh số theo nhân viên', subtitle: 'Đơn online được tính là "Bán online"', headers: ['NHÂN VIÊN', 'ĐƠN HÀNG', 'DOANH THU', 'TRUNG BÌNH / ĐƠN', 'TỶ TRỌNG'], rows: employeeStats(c.inPeriod).map(e => [e.name, String(e.orders), money(e.revenue), money(e.revenue / e.orders), pct(e.revenue, cur.revenue)]) }
    else if (c.report === 'Hủy & trả hàng') table = { title: 'Hủy & trả hàng', subtitle: 'Đơn đã hủy và phiếu trả hàng trong kỳ', headers: ['MÃ', 'NGÀY', 'KHÁCH HÀNG', 'NỘI DUNG', 'GIÁ TRỊ', 'TRẠNG THÁI'], rows: [...cancelled.map(o => [o.id, o.createdAt.split(' ').pop() || '', o.customerName, o.cancelReason || 'Hủy đơn', money(o.total), 'Đã hủy']), ...returned.map(r => [r.id, r.date, r.customer, `Trả ${r.quantity} ${r.medicine}`, money(r.refund), r.status])] }
    else {
      const sold = new Set(items.map(i => i.productId))
      const slow = [...c.products.filter(p => !sold.has(p.id) && p.listed !== false).map(p => ({ productId: p.id, name: p.name, category: p.category, quantity: 0, revenue: 0, cost: 0, profit: 0, orders: 0 })), ...[...items].reverse()]
      const list = c.report === 'Thuốc bán chậm' ? slow : items
      table = { title: c.report, subtitle: 'Theo số lượng bán trong kỳ', headers: ['SẢN PHẨM', 'SỐ LƯỢNG', 'DOANH THU', 'SỐ ĐƠN', 'DANH MỤC'], rows: list.map(i => [i.name, i.quantity.toLocaleString('vi-VN'), money(i.revenue), String(i.orders), i.category]) }
    }
    return {
      metrics: [['Sản phẩm đã bán', cur.quantity.toLocaleString('vi-VN'), change(cur.quantity, old.quantity), 'package'], ['Giao dịch hoàn tất', cur.count.toLocaleString('vi-VN'), change(cur.count, old.count), 'invoice'], ['Đơn đã hủy', `${cancelled.length} đơn`, money(cancelled.reduce((s, o) => s + o.total, 0)), 'close'], ['Sản phẩm trả lại', `${returned.reduce((s, r) => s + r.quantity, 0)} sản phẩm`, `${returned.length} phiếu`, 'archive']],
      charts: onDetail => <section className="card sales-ranking-chart"><div className="report-card-heading"><div><h2>Top 10 thuốc bán chạy</h2><p>Theo số lượng trong kỳ báo cáo</p></div></div>{items.length ? <div className="horizontal-ranking">{items.slice(0, 10).map((r, i) => <button key={r.productId || r.name} onClick={() => onDetail({ title: r.name, value: money(r.revenue), description: `Đã bán ${r.quantity} sản phẩm trong ${r.orders} đơn.`, extra: [['Lợi nhuận gộp', money(r.profit)], ['Tỷ trọng doanh thu', pct(r.revenue, cur.revenue)]] })}><span>{i + 1}</span><strong>{r.name}</strong><i><b style={{ width: `${r.quantity / rankMax * 100}%` }} /></i><em>{r.quantity} SP</em><small>{shortMoney(r.revenue)}</small></button>)}</div> : <Empty />}</section>,
      table,
    }
  }
  if (group === 'suppliers') {
    const inPeriodReceipts = c.receipts.filter(r => inRange(parseDateTime(r.date), c.range))
    const prevReceipts = c.receipts.filter(r => inRange(parseDateTime(r.date), c.prev))
    const value = (list: ReceiptRecord[]) => list.reduce((s, r) => s + r.quantity * r.price, 0)
    const bySupplier = new Map<string, ReceiptRecord[]>()
    for (const r of (c.report === 'Lịch sử nhập hàng' ? c.receipts : inPeriodReceipts)) bySupplier.set(r.supplier, [...(bySupplier.get(r.supplier) || []), r])
    const ranking = [...bySupplier.entries()].map(([name, list]) => ({ name, list, value: value(list) })).sort((a, b) => b.value - a.value)
    const max = Math.max(1, ...ranking.map(r => r.value))
    const pending = c.receipts.filter(r => r.status === 'Chờ xác nhận')
    const rows = c.report === 'Lịch sử nhập hàng'
      ? [...c.receipts].sort((a, b) => (parseDateTime(b.date)?.getTime() || 0) - (parseDateTime(a.date)?.getTime() || 0)).map(r => [r.supplier, r.id, money(r.quantity * r.price), r.date, r.status])
      : ranking.map(r => [r.name, String(r.list.length), money(r.value), r.list.map(x => x.date).sort((a, b) => (parseDateTime(b)?.getTime() || 0) - (parseDateTime(a)?.getTime() || 0))[0] || '—', c.suppliers.find(s => s.name === r.name)?.status || '—'])
    return {
      metrics: [['Tổng giá trị nhập', money(value(inPeriodReceipts)), change(value(inPeriodReceipts), value(prevReceipts)), 'activity'], ['Phiếu nhập kho', `${inPeriodReceipts.length} phiếu`, change(inPeriodReceipts.length, prevReceipts.length), 'download'], ['Nhà cung cấp đang hợp tác', `${c.suppliers.filter(s => s.status === 'Đang hợp tác').length} đối tác`, `${c.suppliers.length} tổng cộng`, 'truck'], ['Phiếu chờ xác nhận', money(value(pending)), `${pending.length} phiếu`, 'invoice']],
      charts: onDetail => <section className="card supplier-purchase-chart"><div className="report-card-heading"><div><h2>Giá trị nhập theo nhà cung cấp</h2><p>{c.report === 'Lịch sử nhập hàng' ? 'Toàn bộ lịch sử' : 'Trong kỳ báo cáo'}</p></div></div>{ranking.length ? <div className="supplier-bars">{ranking.slice(0, 6).map(r => <button key={r.name} onClick={() => onDetail({ title: r.name, value: money(r.value), description: `${r.list.length} phiếu nhập.`, extra: [['Đã nhập kho', String(r.list.filter(x => x.status === 'Đã nhập kho').length)], ['Chờ xác nhận', String(r.list.filter(x => x.status === 'Chờ xác nhận').length)]] })}><strong>{r.name}</strong><span><i style={{ width: `${r.value / max * 100}%` }} /></span><em>{shortMoney(r.value)}</em></button>)}</div> : <Empty />}</section>,
      table: c.report === 'Lịch sử nhập hàng' ? { title: 'Lịch sử nhập hàng', subtitle: 'Toàn bộ phiếu nhập', headers: ['NHÀ CUNG CẤP', 'PHIẾU NHẬP', 'GIÁ TRỊ', 'NGÀY', 'TRẠNG THÁI'], rows } : { title: 'Giá trị mua hàng theo nhà cung cấp', subtitle: 'Tổng hợp phiếu nhập trong kỳ', headers: ['NHÀ CUNG CẤP', 'SỐ PHIẾU', 'GIÁ TRỊ MUA', 'GẦN NHẤT', 'TRẠNG THÁI'], rows },
    }
  }
  // customers
  const top = customerStats(c.inPeriod)
  const prevTop = customerStats(c.inPrev)
  const levelOf = (phone: string, name: string) => c.customers.find(x => (phone && x.phone.replace(/\D/g, '') === phone.replace(/\D/g, '')) || x.name === name)?.level || '—'
  const levels = new Map<string, number>()
  for (const x of c.customers) levels.set(x.level || 'Thành viên', (levels.get(x.level || 'Thành viên') || 0) + 1)
  const segments: PieSegment[] = [...levels.entries()].map(([label, value], i) => ({ label, value, color: COLORS[i % COLORS.length] }))
  const freq = [['1 lần', top.filter(t => t.orders === 1).length], ['2–3 lần', top.filter(t => t.orders >= 2 && t.orders <= 3).length], ['4–5 lần', top.filter(t => t.orders >= 4 && t.orders <= 5).length], ['Trên 5 lần', top.filter(t => t.orders > 5).length]] as [string, number][]
  const buyers = Math.max(1, top.length)
  const rows = c.report === 'Thống kê thành viên'
    ? c.customers.map(x => [x.name, x.level || '—', `${(x.points || 0).toLocaleString('vi-VN')} điểm`, x.phone, x.status])
    : top.map(t => [t.name, levelOf(t.phone, t.name), String(t.orders), money(t.total), money(t.total / t.orders)])
  return {
    metrics: [['Tổng khách hàng', `${c.customers.length.toLocaleString('vi-VN')} khách`, 'hồ sơ đã lưu', 'customers'], ['Khách mua trong kỳ', top.length.toLocaleString('vi-VN'), change(top.length, prevTop.length), 'cart'], ['Số đơn trung bình', `${(top.reduce((s, t) => s + t.orders, 0) / buyers).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} đơn / khách`, 'trong kỳ', 'activity'], ['Giá trị đơn trung bình', money(cur.avg), change(cur.avg, old.avg), 'invoice']],
    charts: onDetail => <section className="report-chart-grid"><div className="card membership-report"><div className="report-card-heading"><div><h2>Phân bổ hạng thành viên</h2><p>Nhấn vào phần tròn xem chi tiết</p></div></div><div style={{ padding: '8px 16px' }}>{segments.length ? <PieChart segments={segments} size={150} centerLabel="Khách hàng" centerValue={c.customers.length.toLocaleString('vi-VN')} onClick={seg => onDetail({ title: `Hạng ${seg.label}`, value: `${seg.value} khách`, description: `Số khách hàng hạng ${seg.label.toLowerCase()}.` })} /> : <Empty />}</div></div><div className="card frequency-report"><div className="report-card-heading"><div><h2>Tần suất mua hàng</h2><p>Số lần mua trong kỳ của khách có thông tin</p></div></div><div className="frequency-list">{freq.map(([label, n]) => <div key={label}><span>{label}</span><i><b style={{ width: `${n / buyers * 100}%` }} /></i><strong>{pct(n, top.length)}</strong></div>)}</div></div></section>,
    table: { title: c.report, subtitle: c.report === 'Thống kê thành viên' ? 'Hồ sơ khách hàng thành viên' : 'Xếp hạng theo tổng chi tiêu trong kỳ', headers: c.report === 'Thống kê thành viên' ? ['KHÁCH HÀNG', 'HẠNG', 'ĐIỂM', 'SỐ ĐIỆN THOẠI', 'TRẠNG THÁI'] : ['KHÁCH HÀNG', 'HẠNG', 'SỐ ĐƠN', 'TỔNG CHI TIÊU', 'TRUNG BÌNH / ĐƠN'], rows },
  }
}

function dayBuckets(r: Range) { const out = []; for (let d = new Date(r.from); d < r.to && out.length < 62; d = addDays(d, 1)) out.push({ from: new Date(d), to: addDays(d, 1), label: d.toLocaleDateString('vi-VN') }); return out }
function weekBuckets(r: Range) { const out = []; for (let d = new Date(r.from); d < r.to; d = addDays(d, 7)) { const to = addDays(d, 7) < r.to ? addDays(d, 7) : r.to; out.push({ from: new Date(d), to, label: `${d.toLocaleDateString('vi-VN')} – ${addDays(to, -1).toLocaleDateString('vi-VN')}` }) } return out }
function monthBuckets(r: Range) { const out = []; for (let d = new Date(r.from.getFullYear(), r.from.getMonth(), 1); d < r.to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) out.push({ from: new Date(d), to: new Date(d.getFullYear(), d.getMonth() + 1, 1), label: `Tháng ${d.getMonth() + 1}/${d.getFullYear()}` }); return out }

function Empty() { return <div className="empty-state"><span>Chưa có dữ liệu trong kỳ này.</span></div> }

function MetricStrip({ items, onDetail }: { items: MetricItem[]; onDetail: (x: Detail) => void }) {
  return <div className="report-metrics">{items.map(([label, value, delta, icon]) => { const d = typeof delta === 'string' ? { text: delta, positive: true, plain: true } : { ...delta, plain: false }; return <button className="card" key={label} onClick={() => onDetail({ title: label, value, description: `Số liệu ${label.toLowerCase()} trong kỳ báo cáo đang chọn.` })}><span><Icon name={icon} /></span><small>{label}</small><strong>{value}</strong><em className={d.plain ? '' : d.positive ? 'positive' : 'negative'}>{d.text}{!d.plain && ' so với kỳ trước'}</em></button> })}</div>
}

function ReportTable({ table, query, setQuery, onDetail }: { table: Table; query: string; setQuery: (x: string) => void; onDetail: (x: Detail) => void }) {
  const [page, setPage] = useState(1)
  const pageSize = 15
  const filtered = table.rows.filter(r => r.join(' ').toLowerCase().includes(query.toLowerCase()))
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const current = Math.min(page, pages)
  return <section className="card report-table-card"><div className="report-card-heading"><div><h2>{table.title}</h2><p>{table.subtitle}</p></div><div className="table-search"><Icon name="search" size={15} /><input value={query} onChange={e => { setQuery(e.target.value); setPage(1) }} placeholder="Lọc dữ liệu trong bảng..." /></div></div><div className="table-wrap"><table><thead><tr>{table.headers.map(x => <th key={x}>{x}</th>)}<th /></tr></thead><tbody>{filtered.slice((current - 1) * pageSize, current * pageSize).map((row, i) => <tr key={`${row[0]}-${i}`}>{row.map((cell, j) => <td key={j}>{j === 0 ? <strong>{cell}</strong> : /^[+-]?\d.*%$/.test(cell) && j === row.length - 1 ? <Badge kind={cell.startsWith('-') ? 'warning' : 'ok'}>{cell}</Badge> : cell}</td>)}<td><button className="mini-action" onClick={() => onDetail({ title: row[0], value: row[2] || row[1], description: table.headers.map((h, k) => `${h}: ${row[k]}`).join(' • ') })}>Chi tiết <Icon name="chevron" /></button></td></tr>)}</tbody></table>{filtered.length === 0 && <Empty />}</div><div className="pagination"><span>Hiển thị <strong>{Math.min(pageSize, filtered.length - (current - 1) * pageSize)}</strong> / {filtered.length} dòng dữ liệu</span><div><button disabled={current <= 1} onClick={() => setPage(current - 1)}>‹</button><button className="active">{current}</button><button disabled={current >= pages} onClick={() => setPage(current + 1)}>›</button></div></div></section>
}
