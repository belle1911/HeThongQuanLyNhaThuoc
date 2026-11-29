import { useEffect, useMemo, useState } from 'react'
import { Badge, Button, Icon, IconName } from './App'
import { useDemoCommerce } from './DemoCommerce'
import { fetchAudit, useCollection, type AuditRow } from '@/lib/persist'
import { monthStartISO, todayISO } from '@/lib/today'
import {
  buildSales, categoryStats, change, conic, dailySeries, inventoryStatus, linePath, money, monthlySeries, parseDateTime,
  previousRange, productStats, rangeOf, relativeTime, salesIn, shortMoney, summarize, weeklySeries,
  type InvoiceRecord, type IssueRecord, type PartnerRecord, type Period, type ReceiptRecord, type Sale,
} from '@/lib/analytics'

/** Tổng quan nhà thuốc: mọi số liệu tính từ dữ liệu trên máy chủ theo kỳ đang chọn. */

type Metric = { label: string; value: string; change: string; positive: boolean; icon: IconName; tone: string; report: string; detail: string; previous: string; note?: boolean }
type ActivityRow = { id: string; title: string; subtitle: string; value: string; time: string; status: string; sale?: Sale }

const periods: Period[] = ['Hôm nay', 'Hôm qua', '7 ngày qua', '30 ngày qua', 'Tháng này', 'Tùy chọn']
const CATEGORY_COLORS = ['#16834a', '#4383c8', '#e1a43d', '#805cac', '#b9c2bd']
const CATEGORY_TONES = ['green', 'blue', 'amber', 'purple', 'gray']
const AUDIT_LABELS: Record<string, string> = { CREATE: 'Thêm', UPDATE: 'Cập nhật', DELETE: 'Xóa', SEED: 'Khởi tạo', BULK: 'Cập nhật hàng loạt', REPLACE: 'Thay thế' }

function DashboardMetric({ item, onClick }: { item: Metric; onClick: () => void }) {
  return <button className="dash-metric card" onClick={onClick}>
    <span className={`dash-metric__icon ${item.tone}`}><Icon name={item.icon} /></span>
    <span className="dash-metric__body"><small>{item.label}</small><strong>{item.value}</strong><em className={item.positive ? 'up' : 'down'}>{item.note ? item.change : <>{item.positive ? '↑' : '↓'} {item.change} <i>so với kỳ trước</i></>}</em></span>
    <Icon name="chevron" size={15} />
  </button>
}

export function Dashboard({ onNavigate }: { onNavigate: (route: string) => void }) {
  const { products, orders } = useDemoCommerce()
  const invoices = useCollection<InvoiceRecord[]>('invoices', [])
  const receipts = useCollection<ReceiptRecord[]>('inventory-receipts', [])
  const issues = useCollection<IssueRecord[]>('inventory-issues', [])
  const customers = useCollection<PartnerRecord[]>('partners-customer', [])
  const [period, setPeriod] = useState<Period>('Hôm nay')
  const [customDraft, setCustomDraft] = useState({ from: monthStartISO(), to: todayISO() })
  const [custom, setCustom] = useState(customDraft)
  const [activityTab, setActivityTab] = useState<'Hóa đơn' | 'Nhập kho' | 'Xuất kho' | 'Khách hàng' | 'Hệ thống'>('Hóa đơn')
  const [report, setReport] = useState<Metric | null>(null)
  const [invoice, setInvoice] = useState<Sale | null>(null)
  const [audit, setAudit] = useState<AuditRow[]>([])
  const [updatedAt, setUpdatedAt] = useState(new Date())

  useEffect(() => { fetchAudit(20).then(setAudit).catch(() => setAudit([])) }, [orders, receipts, issues])
  useEffect(() => { setUpdatedAt(new Date()) }, [orders, invoices, products, receipts, issues])

  const sales = useMemo(() => buildSales(orders, invoices, products), [orders, invoices, products])
  const range = useMemo(() => rangeOf(period, custom), [period, custom])
  const prevRange = useMemo(() => previousRange(range), [range])
  const current = useMemo(() => summarize(salesIn(sales, range)), [sales, range])
  const previous = useMemo(() => summarize(salesIn(sales, prevRange)), [sales, prevRange])
  const inv = useMemo(() => inventoryStatus(products), [products])

  const now = new Date()
  const monthRange = { from: new Date(now.getFullYear(), now.getMonth(), 1), to: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) }
  const prevMonthRange = { from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: new Date(now.getFullYear(), now.getMonth() - 1, now.getDate() + 1) }
  const month = summarize(salesIn(sales, monthRange)), prevMonth = summarize(salesIn(sales, prevMonthRange))
  const unpaid = sales.filter(s => !s.paid && ['Chưa thanh toán', 'Chờ xác nhận'].includes(s.status))
  const pendingReceipts = receipts.filter(r => r.status === 'Chờ xác nhận')
  const pendingIssues = issues.filter(r => r.status === 'Chờ duyệt')

  const metric = (label: string, value: string, cur: number, prev: number, icon: IconName, tone: string, reportName: string, detail: string, prevText: string): Metric => {
    const c = change(cur, prev)
    return { label, value, change: c.text, positive: c.positive, icon, tone, report: reportName, detail, previous: prevText }
  }
  /** Ô trạng thái kho: không so sánh kỳ trước, chỉ báo cần xử lý hay ổn định. */
  const status = (label: string, count: number, icon: IconName, tone: string, reportName: string, detail: string): Metric =>
    ({ label, value: String(count), change: count ? 'Cần xử lý' : 'Ổn định', positive: !count, note: true, icon, tone, report: reportName, detail, previous: '—' })
  const metrics: Metric[] = [
    metric(`Doanh thu ${period.toLowerCase()}`, money(current.revenue), current.revenue, previous.revenue, 'activity', 'green', 'Báo cáo doanh thu', `${current.count} giao dịch, trung bình ${money(current.avg)}/đơn.`, money(previous.revenue)),
    metric('Doanh thu tháng', money(month.revenue), month.revenue, prevMonth.revenue, 'chart', 'blue', 'Báo cáo doanh thu tháng', `Từ ngày 01/${now.getMonth() + 1} đến hôm nay.`, money(prevMonth.revenue)),
    metric('Số đơn hàng', current.count.toLocaleString('vi-VN'), current.count, previous.count, 'invoice', 'purple', 'Báo cáo đơn hàng', `${current.quantity} sản phẩm đã bán cho ${current.customers} khách hàng.`, previous.count.toLocaleString('vi-VN')),
    { label: 'Tổng số thuốc', value: inv.total.toLocaleString('vi-VN'), change: `${products.filter(p => p.listed !== false).length} sản phẩm đang bán`, positive: true, note: true, icon: 'package', tone: 'cyan', report: 'Báo cáo danh mục thuốc', detail: `Tổng tồn ${inv.quantity.toLocaleString('vi-VN')} đơn vị, giá trị ${money(inv.value)} (giá nhập).`, previous: '—' },
    metric('Khách hàng', customers.length.toLocaleString('vi-VN'), current.customers, previous.customers, 'customers', 'indigo', 'Báo cáo khách hàng', `${current.customers} khách mua hàng trong kỳ.`, `${previous.customers} khách mua kỳ trước`),
    status('Thuốc sắp hết hàng', inv.low + inv.out, 'archive', 'amber', 'Báo cáo tồn kho thấp', `${inv.low} sắp hết, ${inv.out} đã hết hàng.`),
    status('Thuốc sắp hết hạn', inv.near, 'calendar', 'orange', 'Báo cáo hạn sử dụng', `Hết hạn trong vòng 90 ngày. ${inv.expired} sản phẩm đã hết hạn.`),
    metric('Lợi nhuận gộp', money(current.profit), current.profit, previous.profit, 'activity', 'emerald', 'Báo cáo lợi nhuận', `Doanh thu ${money(current.revenue)} – giá vốn ${money(current.cost)}.`, money(previous.profit)),
  ]

  // Biểu đồ doanh thu theo ngày: kỳ hiện tại và kỳ trước (vẽ trên cùng thang đo)
  const chartRange = period === 'Hôm nay' || period === 'Hôm qua' ? { from: new Date(range.from.getTime() - 6 * 86400000), to: range.to } : range
  const currentSeries = dailySeries(sales, chartRange)
  const previousSeries = dailySeries(sales, previousRange(chartRange))
  const chartMax = Math.max(1, ...currentSeries.map(p => p.value), ...previousSeries.map(p => p.value))
  const mainLine = linePath(currentSeries.map(p => p.value), 800, 210, chartMax)
  const prevLine = linePath(previousSeries.map(p => p.value), 800, 210, chartMax)
  const xLabels = currentSeries.filter((_, i) => currentSeries.length <= 8 || i % Math.ceil(currentSeries.length / 7) === 0)
  const chartTotal = currentSeries.reduce((s, p) => s + p.value, 0), chartPrevTotal = previousSeries.reduce((s, p) => s + p.value, 0)

  const months = monthlySeries(sales, 6)
  const monthMax = Math.max(1, ...months.map(m => m.value))
  const sixMonthTotal = months.reduce((s, m) => s + m.value, 0)
  const weeks = weeklySeries(sales, 4)
  const weekMax = Math.max(1, ...weeks.map(w => w.revenue))
  const categories = categoryStats(salesIn(sales, range))
  const topCategories = [...categories.slice(0, 4), ...(categories.length > 4 ? [{ label: 'Khác', revenue: categories.slice(4).reduce((s, c) => s + c.revenue, 0), profit: 0 }] : [])]
  const categoryTotal = topCategories.reduce((s, c) => s + c.revenue, 0)
  const bestSellers = productStats(salesIn(sales, range)).slice(0, 10)
  const bestMax = Math.max(1, ...bestSellers.map(b => b.quantity))
  const stablePct = inv.total ? Math.round(inv.inStock / inv.total * 100) : 0

  const alerts = [
    { title: 'Thuốc sắp hết hàng', count: inv.low + inv.out, detail: `${inv.low} dưới mức tối thiểu, ${inv.out} đã hết`, tone: 'amber', icon: 'archive' as IconName, route: 'Quản lý kho', action: 'Kiểm tra kho' },
    { title: 'Thuốc sắp hết hạn', count: inv.near, detail: 'Hết hạn trong vòng 90 ngày', tone: 'orange', icon: 'calendar' as IconName, route: 'Kiểm kê kho', action: 'Xem hạn dùng' },
    { title: 'Thuốc đã hết hạn', count: inv.expired, detail: 'Cần xử lý và lập phiếu hủy', tone: 'red', icon: 'close' as IconName, route: 'Xuất hàng', action: 'Xử lý ngay' },
    { title: 'Hóa đơn chưa thanh toán', count: unpaid.length, detail: `Tổng giá trị ${money(unpaid.reduce((s, x) => s + x.total, 0))}`, tone: 'purple', icon: 'invoice' as IconName, route: 'Hóa đơn', action: 'Đối soát' },
    { title: 'Phiếu nhập chờ xác nhận', count: pendingReceipts.length, detail: pendingIssues.length ? `Ngoài ra còn ${pendingIssues.length} phiếu xuất chờ duyệt` : `${pendingReceipts.length} phiếu nhập đang chờ`, tone: 'blue', icon: 'download' as IconName, route: 'Nhập hàng', action: 'Duyệt phiếu' },
  ]
  const alertTotal = alerts.reduce((s, a) => s + a.count, 0)

  const byDate = <T,>(list: T[], get: (x: T) => Date | null) => [...list].sort((a, b) => (get(b)?.getTime() || 0) - (get(a)?.getTime() || 0))
  const activitySets: Record<typeof activityTab, ActivityRow[]> = {
    'Hóa đơn': sales.slice(0, 6).map(s => ({ id: s.id, title: s.id, subtitle: s.customer, value: money(s.total), time: relativeTime(s.date), status: s.status, sale: s })),
    'Nhập kho': byDate(receipts, r => parseDateTime(r.date)).slice(0, 6).map(r => ({ id: r.id, title: r.id, subtitle: `${r.supplier} • ${r.medicine}`, value: money(r.quantity * r.price), time: r.date, status: r.status })),
    'Xuất kho': byDate(issues, r => parseDateTime(r.date)).slice(0, 6).map(r => ({ id: r.id, title: r.id, subtitle: [r.reason || r.destination, r.medicine].filter(Boolean).join(' • '), value: r.quantity ? `${r.quantity} sản phẩm` : '—', time: r.date, status: r.status })),
    'Khách hàng': customers.slice(0, 6).map(c => ({ id: c.id, title: c.id, subtitle: c.name, value: c.phone, time: c.level ? `Hạng ${c.level}` : '', status: c.status })),
    'Hệ thống': audit.slice(0, 6).map(a => ({ id: String(a.id), title: a.summary || a.collection, subtitle: a.actor, value: AUDIT_LABELS[a.action] || a.action, time: a.at.slice(11, 16), status: 'Thành công' })),
  }
  const activeRows = activitySets[activityTab]

  return <div className="dashboard-v2">
    <section className="dashboard-filter card">
      <div className="period-tabs">{periods.map(item => <button key={item} className={period === item ? 'active' : ''} onClick={() => setPeriod(item)}>{item === 'Tùy chọn' && <Icon name="calendar" size={14} />}{item}</button>)}</div>
      {period === 'Tùy chọn' && <div className="custom-dates"><label><span>Từ ngày</span><input type="date" value={customDraft.from} onChange={e => setCustomDraft({ ...customDraft, from: e.target.value })} /></label><span>→</span><label><span>Đến ngày</span><input type="date" value={customDraft.to} onChange={e => setCustomDraft({ ...customDraft, to: e.target.value })} /></label><Button onClick={() => setCustom(customDraft)}>Áp dụng</Button></div>}
      <div className="filter-updated"><span className="live-dot" /> Cập nhật {updatedAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</div>
    </section>

    <section className="dashboard-metrics">{metrics.map(item => <DashboardMetric key={item.label} item={item} onClick={() => setReport(item)} />)}</section>

    <section className="dash-charts-primary">
      <div className="card dash-chart-card">
        <div className="dash-card-heading"><div><h2>Doanh thu theo ngày</h2><p>{fmtRange(chartRange)}</p></div><div className="chart-legend"><span><i className="green" />Kỳ này</span><span><i className="gray" />Kỳ trước</span></div></div>
        <div className="revenue-highlight"><strong>{money(chartTotal)}</strong><Badge kind={change(chartTotal, chartPrevTotal).positive ? 'ok' : 'warning'}>{change(chartTotal, chartPrevTotal).positive ? '↑' : '↓'} {change(chartTotal, chartPrevTotal).text}</Badge></div>
        {chartTotal === 0 && chartPrevTotal === 0 ? <div className="empty-state dash-chart-empty"><div><Icon name="chart" /></div><strong>Chưa có doanh thu trong kỳ</strong><span>Chọn "7 ngày qua" hoặc "30 ngày qua" để xem biểu đồ.</span></div> : <div className="dual-line-chart">
          <div className="dash-y-axis">{[1, .75, .5, .25, 0].map(f => <span key={f}>{chartMax > 1 ? shortMoney(chartMax * f) : '0'}</span>)}</div>
          <div className="dash-plot"><i /><i /><i /><i /><i />
            <svg viewBox="0 0 800 210" preserveAspectRatio="none" aria-label="Biểu đồ doanh thu theo ngày">
              <defs><linearGradient id="dashArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#16834a" stopOpacity=".2" /><stop offset="1" stopColor="#16834a" stopOpacity="0" /></linearGradient></defs>
              <path className="dash-area" d={mainLine.area} />
              <path className="dash-line dash-line--prev" d={prevLine.line} />
              <path className="dash-line dash-line--main" d={mainLine.line} />
            </svg>
            <div className="dash-x-axis">{xLabels.map(p => <span key={p.label}>{p.label}</span>)}</div>
          </div>
        </div>}
      </div>
      <div className="card dash-chart-card monthly-card">
        <div className="dash-card-heading"><div><h2>Doanh thu theo tháng</h2><p>6 tháng gần nhất</p></div><button className="mini-action" onClick={() => onNavigate('Báo cáo – Thống kê')}>Chi tiết <Icon name="chevron" size={13} /></button></div>
        <div className="monthly-total"><small>Tổng 6 tháng</small><strong>{shortMoney(sixMonthTotal)} VNĐ</strong><span>{change(months[5]?.value || 0, months[4]?.value || 0).text}</span></div>
        <div className="monthly-bars">{months.map(m => <div key={m.label}><span className="bar-value">{shortMoney(m.value)}</span><i style={{ height: `${Math.max(2, m.value / monthMax * 100)}%` }} /><small>{m.label}</small></div>)}</div>
      </div>
    </section>

    <section className="dash-charts-secondary">
      <div className="card comparison-card">
        <div className="dash-card-heading"><div><h2>So sánh doanh số</h2><p>Doanh thu và lợi nhuận 4 tuần gần nhất</p></div><div className="chart-legend"><span><i className="green" />Doanh thu</span><span><i className="blue" />Lợi nhuận</span></div></div>
        <div className="comparison-bars">{weeks.map(w => <div className="comparison-group" key={w.label} title={`${w.label}: ${money(w.revenue)} • lợi nhuận ${money(w.profit)}`}><div><i className="sales" style={{ height: `${Math.max(2, w.revenue / weekMax * 100)}%` }} /><i className="profit" style={{ height: `${Math.max(2, Math.max(0, w.profit) / weekMax * 100)}%` }} /></div><span>{w.label}</span></div>)}</div>
      </div>
      <div className="card category-card">
        <div className="dash-card-heading"><div><h2>Doanh thu theo danh mục</h2><p>Tỷ trọng trong kỳ đang chọn</p></div></div>
        <div className="donut-layout"><div className="category-donut" style={{ background: conic(topCategories.map((c, i) => ({ value: c.revenue, color: CATEGORY_COLORS[i] }))) }}><div><strong>{shortMoney(categoryTotal)}</strong><small>Tổng doanh thu</small></div></div><div className="donut-legend">{topCategories.length === 0 ? <div><span>Chưa có doanh thu trong kỳ</span></div> : topCategories.map((c, i) => <div key={c.label}><i className={CATEGORY_TONES[i]} /><span>{c.label}</span><strong>{categoryTotal ? Math.round(c.revenue / categoryTotal * 100) : 0}%</strong></div>)}</div></div>
      </div>
      <div className="card inventory-chart-card">
        <div className="dash-card-heading"><div><h2>Tổng quan tồn kho</h2><p>{inv.total.toLocaleString('vi-VN')} sản phẩm</p></div><button className="mini-action" onClick={() => onNavigate('Quản lý kho')}>Xem kho <Icon name="chevron" size={13} /></button></div>
        <div className="inventory-donut-row"><div className="inventory-donut" style={{ background: conic([{ value: inv.inStock, color: '#16834a' }, { value: inv.low, color: '#e3a43b' }, { value: inv.out + inv.expired, color: '#df5b54' }]) }}><div><strong>{stablePct}%</strong><small>Ổn định</small></div></div><div><div><i className="green" /><span>Còn hàng</span><strong>{inv.inStock}</strong></div><div><i className="amber" /><span>Sắp hết</span><strong>{inv.low}</strong></div><div><i className="red" /><span>Hết hàng / hết hạn</span><strong>{inv.out + inv.expired}</strong></div></div></div>
      </div>
    </section>

    <section className="dash-bottom-grid">
      <div className="card best-sellers">
        <div className="dash-card-heading"><div><h2>Top 10 thuốc bán chạy</h2><p>Theo số lượng bán {period === 'Tùy chọn' ? 'trong khoảng đã chọn' : period.toLowerCase()}</p></div><button className="mini-action" onClick={() => onNavigate('Báo cáo – Thống kê')}>Xem báo cáo <Icon name="chevron" size={13} /></button></div>
        <div className="seller-list">{bestSellers.length === 0 ? <div className="empty-state"><span>Chưa có giao dịch bán hàng trong kỳ này.</span></div> : bestSellers.map((item, index) => <div key={item.productId || item.name}><span className={`rank rank-${index + 1}`}>{index + 1}</span><div><strong>{item.name}</strong><small>{item.quantity.toLocaleString('vi-VN')} sản phẩm</small></div><span className="seller-bar"><i style={{ width: `${item.quantity / bestMax * 100}%` }} /></span><b>{shortMoney(item.revenue)}</b></div>)}</div>
      </div>
      <div className="card alert-panel">
        <div className="dash-card-heading"><div><h2>Cảnh báo cần xử lý</h2><p>Tính từ dữ liệu kho và hóa đơn hiện tại</p></div><span className="alert-total">{alertTotal} cảnh báo</span></div>
        <div className="alert-list">{alerts.map(alert => <button key={alert.title} onClick={() => onNavigate(alert.route)}><span className={`alert-icon ${alert.tone}`}><Icon name={alert.icon} /></span><div><strong>{alert.title}</strong><small>{alert.detail}</small></div><b>{alert.count}</b><span className="alert-action">{alert.action}<Icon name="chevron" size={12} /></span></button>)}</div>
      </div>
    </section>

    <section className="card recent-panel">
      <div className="dash-card-heading recent-heading"><div><h2>Hoạt động gần đây</h2><p>Giao dịch và thay đổi mới nhất</p></div><button className="mini-action" onClick={() => onNavigate(activityTab === 'Hệ thống' ? 'Nhật ký hoạt động' : activityTab === 'Nhập kho' ? 'Nhập hàng' : activityTab === 'Xuất kho' ? 'Xuất hàng' : activityTab === 'Khách hàng' ? 'Khách hàng' : 'Hóa đơn')}>Xem tất cả <Icon name="chevron" size={13} /></button></div>
      <div className="activity-tabs">{(Object.keys(activitySets) as (keyof typeof activitySets)[]).map(tab => <button key={tab} className={activityTab === tab ? 'active' : ''} onClick={() => setActivityTab(tab)}>{tab}<span>{activitySets[tab].length}</span></button>)}</div>
      <div className="recent-list">{activeRows.length === 0 ? <div className="empty-state"><span>Chưa có dữ liệu.</span></div> : activeRows.map((row, index) => <button key={row.id} onClick={() => row.sale && setInvoice(row.sale)}>
        <span className={`recent-icon recent-${index % 4}`}><Icon name={activityTab === 'Hóa đơn' ? 'invoice' : activityTab === 'Nhập kho' ? 'download' : activityTab === 'Xuất kho' ? 'box' : activityTab === 'Khách hàng' ? 'customers' : 'settings'} /></span>
        <div><strong>{row.title}</strong><small>{row.subtitle}</small></div><span>{row.value}</span><time>{row.time}</time><Badge kind={/Chưa|Chờ|Tạm/.test(row.status) ? 'warning' : 'ok'}>{row.status}</Badge><Icon name="chevron" size={14} />
      </button>)}</div>
    </section>

    {report && <div className="dialog-layer"><section className="dialog dashboard-report-dialog"><div className="dialog__header"><div><div className="eyebrow">BÁO CÁO NHANH</div><h2>{report.report}</h2><p>{period === 'Tùy chọn' ? fmtRange(range) : `Kỳ: ${period}`}</p></div><button className="icon-button" onClick={() => setReport(null)}><Icon name="close" /></button></div><div className="report-dialog-body"><span className={`dash-metric__icon ${report.tone}`}><Icon name={report.icon} /></span><small>{report.label}</small><strong>{report.value}</strong><Badge kind={report.positive ? 'ok' : 'warning'}>{report.note ? report.change : `${report.positive ? '↑' : '↓'} ${report.change} so với kỳ trước`}</Badge><p>{report.detail}</p><div className="report-mini-grid"><div><span>Kỳ trước</span><strong>{report.previous}</strong></div><div><span>Giao dịch kỳ này</span><strong>{current.count}</strong></div><div><span>Khách mua</span><strong>{current.customers}</strong></div></div></div><div className="dialog__footer report-footer"><Button variant="secondary" onClick={() => setReport(null)}>Đóng</Button><Button icon="chart" onClick={() => onNavigate('Báo cáo – Thống kê')}>Mở báo cáo đầy đủ</Button></div></section></div>}
    {invoice && <div className="dialog-layer"><section className="dialog invoice-detail"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT HÓA ĐƠN</div><h2>{invoice.id}</h2><p>{invoice.date.toLocaleString('vi-VN')} • {invoice.channel} • {invoice.employee}</p></div><button className="icon-button" onClick={() => setInvoice(null)}><Icon name="close" /></button></div><div className="invoice-customer"><span><Icon name="customers" /></span><div><small>KHÁCH HÀNG</small><strong>{invoice.customer}</strong><p>{invoice.phone || '—'}</p></div><Badge kind={invoice.paid ? 'ok' : 'warning'}>{invoice.status}</Badge></div><div className="invoice-lines">{invoice.lines.map(l => <div key={l.productId + l.name}><span>{l.name} × {l.quantity}</span><strong>{money(l.revenue)}</strong></div>)}</div><div className="invoice-total"><span>Tổng thanh toán</span><strong>{money(invoice.total)}</strong></div><div className="dialog__footer report-footer"><Button variant="secondary" onClick={() => setInvoice(null)}>Đóng</Button><Button icon="file" onClick={() => { setInvoice(null); onNavigate('Hóa đơn') }}>Xem hóa đơn đầy đủ</Button></div></section></div>}
  </div>
}

function fmtRange(r: { from: Date; to: Date }) {
  const end = new Date(r.to.getTime() - 86400000)
  const f = (d: Date) => d.toLocaleDateString('vi-VN')
  return f(r.from) === f(end) ? f(r.from) : `${f(r.from)} – ${f(end)}`
}
