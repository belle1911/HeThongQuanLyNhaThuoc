'use client'

import { FormEvent, lazy, ReactNode, Suspense, useEffect, useState } from 'react'
import { AuthScreen, type LoginResult } from './AuthScreen'
import { DemoCommerceProvider, useDemoCommerce } from './DemoCommerce'
import { CustomerStore } from './CustomerStore'
import { AccountManagement } from './AccountManagement'
import { Dashboard } from './Dashboard'
import { MedicineManagement } from './MedicineManagement'
import { BusinessPartners } from './BusinessPartners'
import { AuditLog } from './AuditLog'
import { GlobalSearch } from './GlobalSearch'
import { ErrorBoundary } from './ErrorBoundary'
import { clearData, loadAll, onSyncError, setSession as setPersistSession, useCollection } from '@/lib/persist'
import { api, errorMessage, getToken, replaceToken, setToken, setUnauthorizedHandler } from '@/lib/api'
import { SalesPOS } from './SalesPOS'
import { InventoryManagement } from './InventoryManagement'
import { BillingManagement } from './BillingManagement'
import { ReportsAnalytics } from './ReportsAnalytics'
import { DoctorChat, MedicineChatbot } from './CommunicationModules'
import { NotificationCenter, SystemSettings } from './SystemModules'
import { DeveloperHandoff } from './DeveloperHandoff'
import { RoleDashboard, UserProfile } from './RoleDashboard'
import type { SessionUser } from './roles'

const ScanDialog=lazy(()=>import('./ScanDialog').then(module=>({default:module.ScanDialog})))

export type IconName =
  | 'activity'
  | 'archive'
  | 'bell'
  | 'bot'
  | 'box'
  | 'calendar'
  | 'cart'
  | 'chart'
  | 'check'
  | 'chevron'
  | 'clipboard'
  | 'close'
  | 'customers'
  | 'doctor'
  | 'download'
  | 'file'
  | 'grid'
  | 'help'
  | 'invoice'
  | 'logout'
  | 'menu'
  | 'package'
  | 'percent'
  | 'plus'
  | 'search'
  | 'scan'
  | 'settings'
  | 'shield'
  | 'store'
  | 'truck'
  | 'users'

const paths: Record<IconName, ReactNode> = {
  activity: <><path d="M3 12h4l2.5-7 5 14 2.5-7h4" /></>,
  archive: <><path d="M4 7h16v13H4zM3 3h18v4H3zM9 11h6" /></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></>,
  bot: <><rect x="4" y="7" width="16" height="13" rx="3" /><path d="M12 3v4M8 12h.01M16 12h.01M8 16h8" /></>,
  box: <><path d="m21 8-9 5-9-5 9-5zM3 8v9l9 5 9-5V8M12 13v9" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
  cart: <><circle cx="9" cy="20" r="1" /><circle cx="19" cy="20" r="1" /><path d="M3 4h2l2.5 11h11l2-7H7" /></>,
  chart: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>,
  check: <><path d="m5 12 4 4L19 6" /></>,
  chevron: <><path d="m9 18 6-6-6-6" /></>,
  clipboard: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2h6v2M9 9h6M9 13h6M9 17h4" /></>,
  close: <><path d="M18 6 6 18M6 6l12 12" /></>,
  customers: <><circle cx="9" cy="8" r="4" /><path d="M2 21c0-4 3-7 7-7s7 3 7 7M16 3c3 0 5 2 5 5s-2 5-5 5M18 15c2 .8 4 3 4 6" /></>,
  doctor: <><path d="M8 3v5a4 4 0 0 0 8 0V3M6 3h4M14 3h4M12 12v2a6 6 0 0 0 6 6h1" /><circle cx="20" cy="18" r="2" /></>,
  download: <><path d="M12 3v12m0 0 5-5m-5 5-5-5M4 21h16" /></>,
  file: <><path d="M6 2h9l5 5v15H6zM14 2v6h6M9 13h6M9 17h6" /></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.8 9a2.3 2.3 0 1 1 3.4 2c-1.2.7-1.2 1.3-1.2 2M12 17h.01" /></>,
  invoice: <><path d="M6 2h12v20l-3-2-3 2-3-2-3 2zM9 7h6M9 11h6M9 15h4" /></>,
  logout: <><path d="M10 17l5-5-5-5M15 12H3M14 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5" /></>,
  menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
  package: <><path d="m12 2 9 5-9 5-9-5zM3 7v10l9 5 9-5V7M12 12v10" /></>,
  percent: <><path d="m19 5-14 14" /><circle cx="7" cy="7" r="2" /><circle cx="17" cy="17" r="2" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
  scan: <><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10M12 7v10" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" /></>,
  shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" /><path d="m9 12 2 2 4-4" /></>,
  store: <><path d="M3 10h18l-2-6H5zM5 10v10h14V10M9 20v-6h6v6" /></>,
  truck: <><path d="M3 5h12v12H3zM15 9h4l3 4v4h-7z" /><circle cx="7" cy="19" r="2" /><circle cx="18" cy="19" r="2" /></>,
  users: <><circle cx="9" cy="8" r="4" /><path d="M2 21c0-4 3-7 7-7s7 3 7 7M17 11a3 3 0 1 0 0-6M17 14c3 0 5 2 5 5" /></>,
}

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" data-icon={name} className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>
}

const navGroups = [
  { label: 'VẬN HÀNH', items: [
    ['Tổng quan', 'grid'], ['Quản lý thuốc', 'package'], ['Danh mục thuốc', 'clipboard'],
    ['Nhà cung cấp', 'truck'], ['Khách hàng', 'customers'], ['Nhân viên', 'users'],
  ]},
  { label: 'KINH DOANH', items: [
    ['Cửa hàng thuốc', 'store'], ['Giỏ hàng', 'cart'], ['Đơn hàng & Hóa đơn', 'invoice'],
    ['Bán hàng', 'cart'], ['Hóa đơn', 'invoice'], ['Quản lý kho', 'archive'],
    ['Nhập hàng', 'download'], ['Xuất hàng', 'box'], ['Kiểm kê kho', 'check'], ['Khuyến mãi', 'percent'],
  ]},
  { label: 'HỆ THỐNG', items: [
    ['Báo cáo – Thống kê', 'chart'], ['Quản lý tài khoản', 'shield'], ['Nhật ký hoạt động', 'activity'], ['Chatbot tư vấn thuốc', 'bot'],
    ['Chat dược sĩ', 'doctor'], ['Thông báo', 'bell'], ['Cài đặt hệ thống', 'settings'], ['Tài liệu bàn giao', 'file'],
  ]},
] as { label: string; items: [string, IconName][] }[]

/** Mô tả ngắn dưới tiêu đề trang */
const pageDescriptions: Record<string, string> = {
  'Quản lý tài khoản': 'Quản lý người dùng, vai trò và quyền truy cập hệ thống.',
  'Hồ sơ cá nhân': 'Thông tin tài khoản và phạm vi quyền truy cập của bạn.',
  'Nhật ký hoạt động': 'Lịch sử thêm, sửa, xóa dữ liệu được ghi lại trên máy chủ.',
  'Tổng quan': 'Theo dõi hoạt động kinh doanh và vận hành trong ngày hôm nay.',
  'Quản lý thuốc': 'Thêm, sửa, tìm kiếm thuốc; theo dõi giá, tồn kho và hạn sử dụng.',
  'Danh mục thuốc': 'Phân nhóm thuốc để tra cứu, bán hàng và báo cáo dễ dàng hơn.',
  'Nhà cung cấp': 'Thông tin liên hệ và lịch sử giao dịch với nhà cung cấp.',
  'Khách hàng': 'Hồ sơ khách hàng thành viên, điểm tích lũy và lịch sử mua hàng.',
  'Nhân viên': 'Danh sách nhân viên nhà thuốc, chức vụ và trạng thái làm việc.',
  'Cửa hàng thuốc': 'Tìm thuốc theo tên hoặc hoạt chất, xem tồn kho và đặt hàng trực tuyến.',
  'Giỏ hàng': 'Kiểm tra sản phẩm, áp mã khuyến mãi và đặt hàng.',
  'Đơn hàng & Hóa đơn': 'Theo dõi trạng thái đơn hàng và xem lại hóa đơn đã mua.',
  'Bán hàng': 'Bán thuốc tại quầy: quét mã vạch, tính tiền, áp khuyến mãi và in hóa đơn.',
  'Hóa đơn': 'Tra cứu, in hóa đơn, xử lý đơn online và yêu cầu trả hàng.',
  'Quản lý kho': 'Tồn kho theo lô, chứng từ nhập – xuất – điều chuyển và hạn sử dụng.',
  'Nhập hàng': 'Lập và xác nhận phiếu nhập kho từ nhà cung cấp.',
  'Xuất hàng': 'Lập và duyệt phiếu xuất kho, xuất hủy thuốc hết hạn.',
  'Kiểm kê kho': 'Ghi nhận số lượng thực tế và duyệt chênh lệch tồn kho.',
  'Khuyến mãi': 'Tạo mã giảm giá, theo dõi lượt dùng và thời gian áp dụng.',
  'Báo cáo – Thống kê': 'Báo cáo doanh thu, tồn kho, khách hàng, nhân viên; xuất Excel và in.',
  'Chatbot tư vấn thuốc': 'Hỏi đáp nhanh về thuốc, liều dùng và lưu ý khi sử dụng.',
  'Chat dược sĩ': 'Trao đổi trực tiếp với dược sĩ để được tư vấn cách dùng thuốc.',
  'Thông báo': 'Thông báo về đơn hàng, khuyến mãi và cảnh báo kho.',
  'Cài đặt hệ thống': 'Thông tin nhà thuốc, bảo mật, sao lưu và nhật ký hệ thống.',
  'Tài liệu bàn giao': 'Tài liệu kỹ thuật: cơ sở dữ liệu, API và kịch bản kiểm thử.',
}

type Notice = { customerId?: string; id: number | string; title: string; description: string; time?: string; date?: string; read: boolean; tone?: string }

export function Button({ children, variant = 'primary', icon, onClick, type = 'button', disabled }: { children: ReactNode; variant?: 'primary' | 'secondary' | 'ghost'; icon?: IconName; onClick?: () => void; type?: 'button' | 'submit'; disabled?: boolean }) {
  return <button type={type} className={`button button--${variant}`} onClick={onClick} disabled={disabled}>{icon && <Icon name={icon} size={18} />}<span>{children}</span></button>
}

export function Badge({ children, kind = 'ok' }: { children: ReactNode; kind?: string }) {
  return <span className={`badge badge--${kind}`}>{children}</span>
}

function Sidebar({ active, onSelect, mobileOpen, onClose, allowed }: { active: string; onSelect: (value: string) => void; mobileOpen: boolean; onClose: () => void; allowed: string[] }) {
  return <>
    {mobileOpen && <button className="sidebar-overlay" aria-label="Đóng menu" onClick={onClose} />}
    <aside className={`sidebar ${mobileOpen ? 'sidebar--open' : ''}`}>
      <div className="brand">
        <div className="brand__mark"><span className="brand__cross" /></div>
        <div><strong>PHARMASOFT</strong><small>Quản lý nhà thuốc</small></div>
        <button className="icon-button sidebar__close" onClick={onClose} aria-label="Đóng"><Icon name="close" /></button>
      </div>
      <nav className="sidebar__nav">
        {navGroups.map(group => ({...group,items:group.items.filter(([label])=>allowed.includes(label))})).filter(group=>group.items.length>0).map(group => <div className="nav-group" key={group.label}>
          <div className="nav-group__label">{group.label}</div>
          {group.items.map(([label, icon]) => <button key={label} className={`nav-item ${active === label ? 'nav-item--active' : ''}`} onClick={() => { onSelect(label); onClose() }}>
            <Icon name={icon} size={19} /><span>{label}</span>{active === label && <span className="nav-item__active-dot" />}
          </button>)}
        </div>)}
      </nav>
      <div className="sidebar__support">
        <div className="support-icon"><Icon name="help" /></div>
        <div><strong>Cần hỗ trợ?</strong><span>1900 1234</span></div>
        <Icon name="chevron" size={16} />
      </div>
    </aside>
  </>
}

function ChangePasswordDialog({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError('')
    const data = new FormData(event.currentTarget)
    const current = String(data.get('current') || ''), password = String(data.get('password') || ''), confirmation = String(data.get('confirmation') || '')
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) return setError('Mật khẩu mới cần ít nhất 8 ký tự, có cả chữ và số.')
    if (password !== confirmation) return setError('Mật khẩu xác nhận không khớp.')
    setSaving(true)
    try {
      const res = await api<{ message: string; token?: string }>('/auth/change-password', { body: { currentPassword: current, newPassword: password } })
      replaceToken(res.token)
      onDone(res.message)
    } catch (reason) { setError(errorMessage(reason)) } finally { setSaving(false) }
  }
  return <div className="dialog-layer"><section className="dialog account-password-dialog"><div className="dialog__header"><div><div className="eyebrow">BẢO MẬT TÀI KHOẢN</div><h2>Đổi mật khẩu</h2><p>Sau khi đổi, các thiết bị khác đang đăng nhập tài khoản này sẽ bị đăng xuất.</p></div><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div>{error&&<div className="auth-alert"><Icon name="help"/><div><strong>Không thể cập nhật</strong><span>{error}</span></div></div>}<form onSubmit={submit}><div className="form-grid"><label className="field field--wide"><span>Mật khẩu hiện tại</span><input name="current" type="password" autoComplete="current-password" required/></label><label className="field"><span>Mật khẩu mới</span><input name="password" type="password" autoComplete="new-password" minLength={8} required/></label><label className="field"><span>Xác nhận mật khẩu</span><input name="confirmation" type="password" autoComplete="new-password" minLength={8} required/></label></div><div className="dialog__footer"><Button variant="secondary" onClick={onClose}>Hủy bỏ</Button><Button type="submit" disabled={saving}>{saving?'Đang lưu...':'Lưu mật khẩu mới'}</Button></div></form></section></div>
}

function ManagementApp({ user, onLogout, onUserChange }: { user: SessionUser; onLogout: () => void; onUserChange: (user: SessionUser) => void }) {
  const commerce=useDemoCommerce()
  const notices=useCollection<Notice[]>('notices',[])
  const [active, setActive] = useState(user.home)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [passwordDialog,setPasswordDialog]=useState(false)
  const [toast, setToast] = useState<{title:string;text:string;error?:boolean}|null>(null)
  const [navigationTarget,setNavigationTarget]=useState<{route:string;record:string;kind:'order'|'invoice'|'product'|'promotion'}|null>(null)
  const [scanOpen,setScanOpen]=useState(false)
  const [scanMessage,setScanMessage]=useState('')
  const unreadNotices=notices.filter(n=>!n.read&&(user.role==='customer'||!n.customerId))

  function showToast(title:string,text:string,error=false){setToast({title,text,error});window.setTimeout(()=>setToast(null),3500)}
  useEffect(()=>onSyncError(message=>showToast('Không lưu được thay đổi',message,true)),[])

  function navigate(route: string,target?:string) {
    const destination=user.role==='customer'&&route==='Hóa đơn'?'Đơn hàng & Hóa đơn':user.role==='customer'&&(route==='Khuyến mãi'||route==='Quản lý kho')?'Cửa hàng thuốc':user.role!=='customer'&&route==='Đơn hàng & Hóa đơn'?'Hóa đơn':route
    const scanDestination=Boolean(target)&&user.menus.includes(destination)&&(route==='Quản lý thuốc'||route==='Cửa hàng thuốc'||route==='Hóa đơn'||route==='Đơn hàng & Hóa đơn')
    if (destination === 'Hồ sơ cá nhân' || user.menus.includes(destination)||scanDestination) {
      setActive(destination)
      const kind=route==='Khuyến mãi'?'promotion':(route==='Quản lý kho'&&user.role==='customer')||route==='Quản lý thuốc'||route==='Cửa hàng thuốc'?'product':route==='Hóa đơn'?'invoice':route==='Đơn hàng & Hóa đơn'?'order':undefined
      setNavigationTarget(target&&kind?{route:destination,record:target,kind}:null)
    }
  }
  function handleScan(rawValue:string):boolean{
    const candidates=[rawValue.trim()]
    try{
      const parsed=JSON.parse(rawValue) as unknown
      const collect=(value:unknown):void=>{
        if(typeof value==='string'){candidates.push(value.trim());return}
        if(Array.isArray(value)){value.forEach(collect);return}
        if(value&&typeof value==='object')Object.values(value as Record<string,unknown>).forEach(collect)
      }
      collect(parsed)
    }catch{}
    try{
      const url=new URL(rawValue)
      url.searchParams.forEach(value=>candidates.push(value.trim()))
      candidates.push(decodeURIComponent(url.pathname.split('/').filter(Boolean).pop()||''))
    }catch{}
    for(const value of [...candidates]){
      for(const match of value.matchAll(/\b(?:DH|HD)[A-Z0-9-]+\b/gi))candidates.push(match[0])
    }
    const normalized=[...new Set(candidates.map(value=>value.trim()).filter(Boolean))]
    const product=commerce.products.find(item=>normalized.some(value=>value.toLowerCase()===item.id.toLowerCase()||value.toLowerCase()===item.barcode.toLowerCase()))
    if(product){
      const route=user.role==='customer'?'Cửa hàng thuốc':'Quản lý thuốc'
      if(!user.menus.includes(route)){setScanMessage('Bạn không có quyền xem thông tin sản phẩm.');return false}
      setNavigationTarget({route,record:product.id,kind:'product'})
      setActive(route)
      setScanMessage('')
      setScanOpen(false)
      return true
    }
    const order=commerce.orders.find(item=>normalized.some(value=>value.toLowerCase()===item.id.toLowerCase()||value.toLowerCase()===item.invoiceId.toLowerCase()))
    const scannedOrderId=normalized.find(value=>/^DH[A-Z0-9-]+$/i.test(value))
    const scannedInvoiceId=normalized.find(value=>/^HD[A-Z0-9-]+$/i.test(value))
    if(order||scannedOrderId||scannedInvoiceId){
      const isCustomer=user.role==='customer'
      const route=isCustomer?'Đơn hàng & Hóa đơn':'Hóa đơn'
      if(!user.menus.includes(route)){setScanMessage('Bạn không có quyền xem hóa đơn.');return false}
      const record=order?(isCustomer?order.id:order.invoiceId):isCustomer?(scannedOrderId||scannedInvoiceId!):(scannedInvoiceId||scannedOrderId!)
      setNavigationTarget({route,record,kind:isCustomer?'order':'invoice'})
      setActive(route)
      setScanMessage('')
      setScanOpen(false)
      return true
    }
    setScanMessage(`Mã “${rawValue.trim()}” không khớp với sản phẩm, đơn hàng hoặc hóa đơn nào trong hệ thống.`)
    return false
  }

  const heading = active === 'Tổng quan' ? (user.role==='admin'?'Tổng quan nhà thuốc':`Tổng quan ${user.roleLabel.toLowerCase()}`) : active
  const showReportActions = active === 'Tổng quan' && user.role === 'admin'

  return <div className="app-shell">
    <Sidebar active={active} onSelect={navigate} mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} allowed={user.menus} />
    <main className="main">
      <header className="topbar">
        <button className="icon-button mobile-menu" onClick={() => setMobileOpen(true)} aria-label="Mở menu"><Icon name="menu" /></button>
        <GlobalSearch role={user.role} menus={user.menus} onOpen={navigate} />{user.role!=='customer'&&<button className="scan-launch-button" onClick={()=>{setScanMessage('');setScanOpen(true)}} aria-label="Quét QR hoặc mã vạch"><Icon name="scan"/><span>Quét mã</span></button>}
        <div className="topbar__actions">
          <div className="popover-wrap">
            <button className="icon-button notification-button" onClick={() => { setNotificationsOpen(!notificationsOpen); setProfileOpen(false) }} aria-label="Thông báo"><Icon name="bell" />{unreadNotices.length > 0 && <span aria-label={`${unreadNotices.length} thông báo chưa đọc`}>{unreadNotices.length > 99 ? '99+' : unreadNotices.length}</span>}</button>
            {notificationsOpen && <div className="popover notification-popover">
              <div className="popover__title"><strong>Thông báo mới</strong><span className="muted">{unreadNotices.length} chưa đọc</span></div>
              {unreadNotices.slice(0,3).map(n=><div className="notification-item" key={n.id}><i className={`dot dot--${n.tone==='red'?'red':n.tone==='green'?'green':'amber'}`} /><div><strong>{n.title}</strong><span>{n.description}</span><small>{n.date||n.time}</small></div></div>)}
              {unreadNotices.length===0&&<div className="notification-item"><i className="dot dot--green" /><div><strong>Không có thông báo mới</strong><span>Bạn đã xem hết thông báo.</span></div></div>}
              <button className="popover__footer" onClick={() => { navigate('Thông báo'); setNotificationsOpen(false) }}>Xem tất cả thông báo <Icon name="chevron" size={15} /></button>
            </div>}
          </div>
          <span className="topbar__divider" />
          <div className="popover-wrap">
            <button className="profile" onClick={() => { setProfileOpen(!profileOpen); setNotificationsOpen(false) }}>
              <span className="avatar">{user.avatar?<img src={user.avatar} alt="" style={{width:"100%",height:"100%",objectFit:"cover",borderRadius:"inherit"}}/>:user.initials}</span><span className="profile__info"><strong>{user.name}</strong><small>{user.roleLabel}</small></span><Icon name="chevron" size={15} />
            </button>
            {profileOpen && <div className="popover profile-popover">
              <button onClick={() => {navigate('Hồ sơ cá nhân');setProfileOpen(false)}}><Icon name="users" />Hồ sơ cá nhân</button>
              <button onClick={()=>{setPasswordDialog(true);setProfileOpen(false)}}><Icon name="shield"/>Đổi mật khẩu</button>
              {user.menus.includes('Quản lý tài khoản')&&<button onClick={() => {navigate('Quản lý tài khoản');setProfileOpen(false)}}><Icon name="settings" />Quản lý tài khoản</button>}
              <hr /><button className="danger-text" onClick={onLogout}><Icon name="logout" />Đăng xuất</button>
            </div>}
          </div>
        </div>
      </header>

      <div className="page">
        <div className="breadcrumb"><button type="button" className="breadcrumb__home" title="Về trang chính" onClick={() => navigate(user.home)}>PHARMASOFT</button><Icon name="chevron" size={13} /><strong>{active}</strong></div>
        <div className="page-heading">
          <div><h1>{heading}</h1><p>{pageDescriptions[active] || 'Theo dõi hoạt động kinh doanh và vận hành trong ngày hôm nay.'}</p></div>
          {showReportActions && user.menus.includes('Báo cáo – Thống kê') && <div className="page-heading__actions"><Button icon="chart" onClick={() => navigate('Báo cáo – Thống kê')}>Xem báo cáo</Button></div>}
        </div>

        <ErrorBoundary resetKey={active}>{active==='Hồ sơ cá nhân'?<UserProfile user={user} onUpdated={onUserChange}/>
        :active === 'Quản lý tài khoản' ? <AccountManagement currentUser={user} />
        : ['Cửa hàng thuốc','Giỏ hàng','Đơn hàng & Hóa đơn'].includes(active)?<CustomerStore key={active} user={user} initialView={active==='Giỏ hàng'?'cart':active==='Đơn hàng & Hóa đơn'?'orders':'store'} initialOrderId={navigationTarget?.route===active&&['order','invoice'].includes(navigationTarget.kind)?navigationTarget.record:undefined} initialProductId={['product','promotion'].includes(navigationTarget?.kind||'')?navigationTarget?.record:undefined}/>
        :active === 'Tổng quan' ? (user.role==='admin'?<Dashboard onNavigate={navigate}/>:<RoleDashboard user={user} onNavigate={navigate}/>)
        : ['Quản lý thuốc', 'Danh mục thuốc'].includes(active) ? <MedicineManagement key={active} initialTab={active === 'Danh mục thuốc' ? 'categories' : 'medicines'} initialScanCode={navigationTarget?.route===active&&navigationTarget.kind==='product'?navigationTarget.record:undefined} canViewHistory={user.role==='admin'||user.menus.includes('Quản lý thuốc')} />
        : ['Nhà cung cấp','Khách hàng','Nhân viên'].includes(active) ? <BusinessPartners key={active} mode={active === 'Nhà cung cấp' ? 'supplier' : active === 'Khách hàng' ? 'customer' : 'employee'} />
        : active === 'Bán hàng' ? <SalesPOS />
        : ['Quản lý kho', 'Nhập hàng', 'Xuất hàng', 'Kiểm kê kho'].includes(active) ? <InventoryManagement key={active} initialTab={active === 'Nhập hàng' ? 'receipts' : active === 'Xuất hàng' ? 'issues' : active === 'Kiểm kê kho' ? 'stocktakes' : 'overview'} />
        : ['Hóa đơn', 'Khuyến mãi'].includes(active) ? <BillingManagement key={active} initialTab={active === 'Khuyến mãi' ? 'promotions' : 'invoices'} initialRecord={navigationTarget?.route===active?navigationTarget.record:undefined}/>
        : active === 'Nhật ký hoạt động' ? <AuditLog />
        : active === 'Báo cáo – Thống kê' ? <ReportsAnalytics />
        : active === 'Chatbot tư vấn thuốc' ? <MedicineChatbot onNavigate={navigate} />
        : active === 'Chat dược sĩ' ? <DoctorChat staff={user.role==='pharmacist'||user.role==='admin'} userName={user.name} userInitials={user.initials} />
        : active === 'Thông báo' ? <NotificationCenter onUnreadChange={()=>{}} onNavigate={navigate} canEdit={user.role!=='customer'} />
        : active === 'Cài đặt hệ thống' ? <SystemSettings />
        : active === 'Tài liệu bàn giao' ? <DeveloperHandoff onNavigate={navigate} />
        : <div className="empty-state"><div><Icon name="shield" /></div><strong>Bạn không có quyền truy cập trang này</strong><span>Vui lòng chọn chức năng khác trong menu.</span></div>}</ErrorBoundary>
        <footer>© {new Date().getFullYear()} PHARMASOFT • Phiên bản 2.0 <span><Icon name="shield" size={14} /> Dữ liệu được bảo mật</span></footer>
      </div>
    </main>
    {scanOpen&&<Suspense fallback={<div className="dialog-layer"><section className="dialog scan-dialog"><p>Đang tải chức năng quét...</p></section></div>}><ScanDialog message={scanMessage} onClose={()=>setScanOpen(false)} onScan={handleScan}/></Suspense>}
    {passwordDialog&&<ChangePasswordDialog onClose={()=>setPasswordDialog(false)} onDone={message=>{setPasswordDialog(false);showToast('Đổi mật khẩu thành công',message)}}/>}
    {toast && <div className={`toast ${toast.error?'toast--error':''}`} role="status"><span><Icon name={toast.error?'help':'check'} /></span><div><strong>{toast.title}</strong><small>{toast.text}</small></div><button onClick={() => setToast(null)} aria-label="Đóng"><Icon name="close" size={17} /></button></div>}
  </div>
}

function LoadingScreen({ title, text }: { title: string; text: string }) {
  return <div className="auth-shell auth-shell--single"><section className="auth-panel"><div className="auth-step-icon"><span className="spinner" /></div><div className="auth-heading centered"><h2>{title}</h2><p>{text}</p></div></section></div>
}

export default function App() {
  const [session, setSession] = useState<SessionUser | null>(null)
  const [status, setStatus] = useState<'checking' | 'loading' | 'ready' | 'signedOut' | 'error'>('checking')
  const [loadError, setLoadError] = useState('')

  function signOutLocal() {
    setToken(null); clearData(); setPersistSession(null); setSession(null); setStatus('signedOut')
  }

  async function enter(user: SessionUser) {
    setPersistSession(user); setSession(user); setStatus('loading')
    try { await loadAll(); setStatus('ready') }
    catch (reason) { setLoadError(errorMessage(reason, 'Không tải được dữ liệu.')); setStatus('error') }
  }

  // Hồ sơ được sửa ở trang Cài đặt hệ thống -> cập nhật tên hiển thị
  useEffect(() => {
    const onUpdated = (e: Event) => { const user = (e as CustomEvent<SessionUser>).detail; if (user) userChanged(user) }
    window.addEventListener('pharmasoft:user-updated', onUpdated)
    return () => window.removeEventListener('pharmasoft:user-updated', onUpdated)
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(signOutLocal)
    if (!getToken()) { setStatus('signedOut'); return }
    // Còn token từ lần trước: hỏi server xem phiên còn hiệu lực không
    api<{ user: SessionUser }>('/auth/me')
      .then(res => enter(res.user))
      .catch(() => signOutLocal())
    return () => setUnauthorizedHandler(null)
  }, [])

  function authenticated(result: LoginResult, remember: boolean) {
    setToken(result.token, remember)
    void enter(result.user)
  }
  async function logout() {
    try { await api('/auth/logout', { method: 'POST' }) } catch { /* token có thể đã hết hạn */ }
    signOutLocal()
  }
  function userChanged(user: SessionUser) { setPersistSession(user); setSession(user) }

  if (status === 'checking') return <LoadingScreen title="Đang kiểm tra phiên đăng nhập" text="PHARMASOFT đang chuẩn bị không gian làm việc của bạn." />
  if (status === 'signedOut' || !session) return <AuthScreen onAuthenticated={authenticated} />
  if (status === 'loading') return <LoadingScreen title="Đang tải dữ liệu" text={`Xin chào ${session.name}, hệ thống đang tải dữ liệu theo quyền ${session.roleLabel}.`} />
  if (status === 'error') return <div className="auth-shell auth-shell--single"><section className="auth-panel"><div className="auth-heading centered"><h2>Không tải được dữ liệu</h2><p>{loadError}</p></div><div style={{display:'flex',gap:8,justifyContent:'center'}}><Button onClick={() => void enter(session)}>Thử lại</Button><Button variant="secondary" onClick={() => void logout()}>Đăng xuất</Button></div></section></div>
  return <DemoCommerceProvider user={session}><ManagementApp key={session.id + session.role} user={session} onLogout={() => void logout()} onUserChange={userChanged} /></DemoCommerceProvider>
}
