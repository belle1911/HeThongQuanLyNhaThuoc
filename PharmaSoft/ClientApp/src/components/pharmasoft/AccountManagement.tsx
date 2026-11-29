import { FormEvent, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Icon, IconName } from './App'
import { roleIcon, type SessionUser } from './roles'
import { api, errorMessage } from '@/lib/api'
import { ACCOUNT_COLUMNS, exportToExcel } from '@/lib/excel'
import { Pagination, usePagination } from './Pagination'

/** Quản lý tài khoản: mọi thao tác gọi API /api/users (server kiểm tra quyền). */

type Account = SessionUser
type RolePermission = { role: string; label: string; menus: string[]; read: string[]; write: string[] }

const ROLE_ORDER = ['admin', 'manager', 'pharmacist', 'cashier', 'warehouse', 'doctor', 'customer']
const collectionLabels: Record<string, string> = {
  products: 'Thuốc / sản phẩm', categories: 'Danh mục thuốc', orders: 'Đơn hàng', invoices: 'Hóa đơn', returns: 'Trả hàng',
  promotions: 'Khuyến mãi', notices: 'Thông báo', 'live-chat': 'Chat bác sĩ', 'pos-customers': 'Thành viên (POS)',
  'partners-customer': 'Khách hàng', 'partners-employee': 'Nhân viên', 'partners-supplier': 'Nhà cung cấp',
  'inventory-stock': 'Tồn kho theo lô', 'inventory-receipts': 'Phiếu nhập', 'inventory-issues': 'Phiếu xuất',
  'inventory-transfers': 'Điều chuyển kho', 'inventory-stocktakes': 'Kiểm kê', settings: 'Cài đặt hệ thống',
  'chatbot-medicines': 'Dữ liệu chatbot', doctors: 'Danh sách bác sĩ',
}

export function AccountManagement({ currentUser }: { currentUser: SessionUser }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [permissions, setPermissions] = useState<RolePermission[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ok' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [selectedRole, setSelectedRole] = useState('admin')
  const [tab, setTab] = useState<'accounts' | 'roles'>('accounts')
  const [dialog, setDialog] = useState<'form' | 'detail' | 'lock' | 'reset' | null>(null)
  const [selected, setSelected] = useState<Account | null>(null)
  const [editing, setEditing] = useState(false)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null)

  const isAdmin = currentUser.role === 'admin'
  const labelOf = (role: string) => permissions.find(p => p.role === role)?.label || role
  /** Vai trò mà người đang đăng nhập được phép gán (quản lý không gán được admin/manager). */
  const assignableRoles = ROLE_ORDER.filter(r => isAdmin || !['admin', 'manager'].includes(r))
  const canManage = (account: Account) => isAdmin || !['admin', 'manager'].includes(account.role)

  async function load() {
    setLoadState('loading')
    try {
      const [users, matrix] = await Promise.all([api<Account[]>('/users'), api<RolePermission[]>('/auth/permissions')])
      setAccounts(users); setPermissions(matrix); setLoadState('ok')
    } catch (reason) { setLoadError(errorMessage(reason)); setLoadState('error') }
  }
  useEffect(() => { void load() }, [])

  const filtered = useMemo(() => accounts.filter(a =>
    (a.name.toLowerCase().includes(query.toLowerCase()) || a.email.toLowerCase().includes(query.toLowerCase()) || a.username.toLowerCase().includes(query.toLowerCase())) &&
    (roleFilter === 'all' || a.role === roleFilter) && (statusFilter === 'all' || a.status === statusFilter)), [accounts, query, roleFilter, statusFilter])
  const pg = usePagination(filtered, `${query}|${roleFilter}|${statusFilter}`)
  function handleExport() {
    exportToExcel(ACCOUNT_COLUMNS, filtered.map(a => ({ name: a.name, username: a.username, email: a.email, phone: a.phone, role: a.roleLabel, lastLogin: a.lastLoginAt || 'Chưa đăng nhập', status: a.status === 'locked' ? 'Đã khóa' : 'Đang hoạt động' })), 'tai-khoan')
  }

  function notify(text: string, error = false) { setToast({ text, error }); window.setTimeout(() => setToast(null), 3200) }
  function open(type: typeof dialog, account: Account | null = null) { setSelected(account); setFormError(''); setDialog(type) }
  function replace(user: Account) { setAccounts(list => list.some(a => a.id === user.id) ? list.map(a => a.id === user.id ? user : a) : [...list, user]) }

  async function saveAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setFormError('')
    const data = new FormData(event.currentTarget)
    const get = (key: string) => String(data.get(key) || '').trim()
    setSaving(true)
    try {
      if (editing && selected) {
        const res = await api<{ user: Account }>(`/users/${selected.id}`, { method: 'PUT', body: { name: get('name'), email: get('email'), phone: get('phone'), role: get('role') } })
        replace(res.user); notify('Cập nhật tài khoản thành công')
      } else {
        if (get('password') !== get('confirmation')) { setFormError('Mật khẩu xác nhận không khớp.'); return }
        const res = await api<{ user: Account }>('/users', { body: { username: get('username'), name: get('name'), email: get('email'), phone: get('phone'), role: get('role'), password: get('password') } })
        replace(res.user); notify(`Đã tạo tài khoản ${res.user.username}`)
      }
      setDialog(null)
    } catch (reason) { setFormError(errorMessage(reason)) } finally { setSaving(false) }
  }
  async function toggleLock() {
    if (!selected) return
    try {
      const res = await api<{ user: Account }>(`/users/${selected.id}/status`, { method: 'PUT', body: { status: selected.status === 'locked' ? 'active' : 'locked' } })
      replace(res.user); setDialog(null)
      notify(res.user.status === 'locked' ? 'Đã khóa tài khoản và đăng xuất mọi thiết bị' : 'Đã mở khóa tài khoản')
    } catch (reason) { setDialog(null); notify(errorMessage(reason), true) }
  }
  async function resetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setFormError('')
    if (!selected) return
    const data = new FormData(event.currentTarget)
    const password = String(data.get('password') || '')
    if (password !== String(data.get('confirmation') || '')) { setFormError('Mật khẩu xác nhận không khớp.'); return }
    setSaving(true)
    try {
      const res = await api<{ message: string }>(`/users/${selected.id}/reset-password`, { body: { password } })
      setDialog(null); notify(res.message)
    } catch (reason) { setFormError(errorMessage(reason)) } finally { setSaving(false) }
  }

  const rolePermission = permissions.find(p => p.role === selectedRole)
  const collections = Object.keys(collectionLabels)

  return <div className="account-module">
    <div className="account-tabs"><button className={tab === 'accounts' ? 'active' : ''} onClick={() => setTab('accounts')}><Icon name="users" />Danh sách tài khoản <span>{accounts.length}</span></button><button className={tab === 'roles' ? 'active' : ''} onClick={() => setTab('roles')}><Icon name="shield" />Vai trò & phân quyền</button></div>
    {loadState === 'error' && <div className="auth-alert"><Icon name="help" /><div><strong>Không tải được danh sách tài khoản</strong><span>{loadError}</span></div><Button variant="secondary" onClick={() => void load()}>Thử lại</Button></div>}
    {tab === 'accounts' ? <>
      <div className="account-stats">
        <div className="card"><span className="account-stat-icon green"><Icon name="users" /></span><div><small>Tổng tài khoản</small><strong>{accounts.length}</strong><em>{accounts.filter(a => a.role === 'customer').length} khách hàng • {accounts.filter(a => a.role !== 'customer').length} nhân sự</em></div></div>
        <div className="card"><span className="account-stat-icon blue"><Icon name="check" /></span><div><small>Đang hoạt động</small><strong>{accounts.filter(a => a.status === 'active').length}</strong><em>{accounts.filter(a => a.lastLoginAt).length} tài khoản đã từng đăng nhập</em></div></div>
        <div className="card"><span className="account-stat-icon amber"><Icon name="shield" /></span><div><small>Tài khoản bị khóa</small><strong>{accounts.filter(a => a.status === 'locked').length}</strong><em>Không thể đăng nhập</em></div></div>
      </div>
      <section className="card accounts-card">
        <div className="supabase-sync-status"><Icon name="shield" size={14} /><span>{loadState === 'loading' ? 'Đang tải từ máy chủ...' : `${accounts.length} tài khoản từ máy chủ PHARMASOFT`}{!isAdmin && ' • Quản lý cửa hàng không chỉnh sửa được tài khoản Quản trị viên / Quản lý'}</span></div>
        <div className="accounts-toolbar">
          <div className="table-search account-search"><Icon name="search" size={17} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Tìm theo tên, username hoặc email..." /></div>
          <select value={roleFilter} onChange={e => setRoleFilter(e.target.value)}><option value="all">Tất cả vai trò</option>{ROLE_ORDER.map(r => <option key={r} value={r}>{labelOf(r)}</option>)}</select>
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="all">Tất cả trạng thái</option><option value="active">Đang hoạt động</option><option value="locked">Đã khóa</option></select>
          <Button variant="secondary" icon="download" onClick={handleExport}>Xuất Excel</Button>
          <Button icon="plus" onClick={() => { setEditing(false); open('form') }}>Thêm tài khoản</Button>
        </div>
        <div className="table-wrap"><table className="accounts-table"><thead><tr><th>STT</th><th>NGƯỜI DÙNG</th><th>LIÊN HỆ</th><th>VAI TRÒ</th><th>ĐĂNG NHẬP GẦN NHẤT</th><th>TRẠNG THÁI</th><th>THAO TÁC</th></tr></thead><tbody>
          {pg.items.map((account, i) => {
            const manageable = canManage(account), self = account.id === currentUser.id
            return <tr key={account.id}><td className="stt-cell">{pg.start + i + 1}</td><td><div className="account-user"><span>{account.initials}</span><div><strong>{account.name}{self && ' (bạn)'}</strong><small>{account.username} • {account.id}</small></div></div></td><td><strong>{account.email}</strong><small>{account.phone}</small></td><td><span className="role-chip">{account.roleLabel}</span></td><td>{account.lastLoginAt || 'Chưa đăng nhập'}</td><td><Badge kind={account.status === 'locked' ? 'danger' : 'ok'}>{account.status === 'locked' ? 'Đã khóa' : 'Đang hoạt động'}</Badge></td>
              <td><div className="account-actions"><button title="Xem chi tiết" onClick={() => open('detail', account)}><Icon name="file" /></button>{manageable && <><button title="Chỉnh sửa" onClick={() => { setEditing(true); open('form', account) }}><Icon name="settings" /></button><button title="Đặt lại mật khẩu" onClick={() => open('reset', account)}><Icon name="shield" /></button>{!self && <button className={account.status === 'locked' ? 'unlock' : 'lock'} title={account.status === 'locked' ? 'Mở khóa' : 'Khóa'} onClick={() => open('lock', account)}><Icon name={account.status === 'locked' ? 'check' : 'logout'} /></button>}</>}</div></td></tr>
          })}
        </tbody></table>{loadState === 'ok' && filtered.length === 0 && <div className="empty-state"><div><Icon name="search" /></div><strong>Không có tài khoản phù hợp</strong><span>Thử đổi từ khóa hoặc bộ lọc.</span></div>}</div>
        <Pagination page={pg.page} totalPages={pg.totalPages} total={filtered.length} shown={pg.items.length} noun="tài khoản" onPage={pg.setPage} />
      </section>
    </> : <section className="roles-layout">
      <aside className="card role-list"><div><strong>Vai trò hệ thống</strong><small>Chọn vai trò để xem quyền</small></div>{ROLE_ORDER.map((role, index) => <button key={role} className={selectedRole === role ? 'active' : ''} onClick={() => setSelectedRole(role)}><span className={`role-icon role-${index}`}><Icon name={roleIcon(role) as IconName} /></span><span><strong>{labelOf(role)}</strong><small>{accounts.filter(a => a.role === role).length} tài khoản</small></span><Icon name="chevron" size={15} /></button>)}</aside>
      <div className="card permission-card">
        <div className="permission-header"><div><span className="account-stat-icon green"><Icon name="shield" /></span><div><h2>{labelOf(selectedRole)}</h2><p>Quyền do máy chủ kiểm tra cho mọi yêu cầu API của vai trò này.</p></div></div></div>
        <div className="permission-note"><Icon name="help" /><span>Menu được phép: {rolePermission?.menus.join(', ') || '—'}</span></div>
        <div className="permission-table-wrap"><table className="permission-table"><thead><tr><th>DỮ LIỆU</th><th>XEM</th><th>THÊM / SỬA / XÓA</th></tr></thead><tbody>{collections.map(c => {
          const read = rolePermission?.read.includes(c), write = rolePermission?.write.includes(c)
          return <tr key={c}><td>{collectionLabels[c]}</td><td><span className={read ? 'permission-yes' : 'permission-no'}>{read ? <Icon name="check" size={15} /> : '—'}</span></td><td><span className={write ? 'permission-yes' : 'permission-no'}>{write ? <Icon name="check" size={15} /> : '—'}</span></td></tr>
        })}</tbody></table></div>
        {selectedRole === 'customer' && <div className="permission-note"><Icon name="shield" /><span>Khách hàng chỉ nhận đơn hàng và hồ sơ thành viên của chính mình, không thấy giá nhập; đặt/hủy đơn qua API riêng có kiểm tra tồn kho.</span></div>}
      </div>
    </section>}

    {dialog === 'form' && <div className="dialog-layer"><section className="dialog account-dialog"><div className="dialog__header"><div><div className="eyebrow">{editing ? 'CHỈNH SỬA NGƯỜI DÙNG' : 'NGƯỜI DÙNG MỚI'}</div><h2>{editing ? 'Cập nhật tài khoản' : 'Thêm tài khoản mới'}</h2><p>{editing ? 'Đổi vai trò sẽ đăng xuất tài khoản khỏi mọi thiết bị.' : 'Mật khẩu ban đầu cần ít nhất 8 ký tự, có cả chữ và số.'}</p></div><button className="icon-button" onClick={() => setDialog(null)}><Icon name="close" /></button></div>
      {formError && <div className="auth-alert"><Icon name="help" /><div><strong>Không thể lưu</strong><span>{formError}</span></div></div>}
      <form onSubmit={saveAccount}><div className="form-grid">
        <label className="field field--wide"><span>Họ và tên *</span><input name="name" defaultValue={selected?.name} placeholder="Nguyễn Văn An" required /></label>
        {!editing && <label className="field"><span>Username *</span><input name="username" placeholder="duocsi02" autoComplete="off" required /></label>}
        <label className="field"><span>Email *</span><input name="email" type="email" defaultValue={selected?.email} placeholder="email@pharmasoft.vn" required /></label>
        <label className="field"><span>Số điện thoại *</span><input name="phone" defaultValue={selected?.phone} placeholder="0901234567" required /></label>
        <label className="field"><span>Vai trò</span><select name="role" defaultValue={selected?.role || 'pharmacist'} disabled={editing && selected?.id === currentUser.id}>{assignableRoles.map(r => <option key={r} value={r}>{labelOf(r)}</option>)}</select></label>
        {!editing && <><label className="field"><span>Mật khẩu ban đầu *</span><input name="password" type="password" autoComplete="new-password" minLength={8} required /></label><label className="field"><span>Xác nhận mật khẩu *</span><input name="confirmation" type="password" autoComplete="new-password" minLength={8} required /></label></>}
      </div><div className="dialog__footer"><Button variant="secondary" onClick={() => setDialog(null)}>Hủy bỏ</Button><Button type="submit" disabled={saving}>{saving ? 'Đang lưu...' : editing ? 'Lưu thay đổi' : 'Tạo tài khoản'}</Button></div></form></section></div>}
    {dialog === 'detail' && selected && <div className="dialog-layer"><section className="dialog detail-dialog"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT TÀI KHOẢN</div><h2>Thông tin người dùng</h2></div><button className="icon-button" onClick={() => setDialog(null)}><Icon name="close" /></button></div><div className="detail-profile"><span>{selected.initials}</span><h3>{selected.name}</h3><Badge kind={selected.status === 'locked' ? 'danger' : 'ok'}>{selected.status === 'locked' ? 'Đã khóa' : 'Đang hoạt động'}</Badge></div><div className="detail-grid"><div><small>MÃ TÀI KHOẢN</small><strong>{selected.id}</strong></div><div><small>USERNAME</small><strong>{selected.username}</strong></div><div><small>VAI TRÒ</small><strong>{selected.roleLabel}</strong></div><div><small>EMAIL</small><strong>{selected.email}</strong></div><div><small>SỐ ĐIỆN THOẠI</small><strong>{selected.phone}</strong></div><div><small>ĐĂNG NHẬP GẦN NHẤT</small><strong>{selected.lastLoginAt || 'Chưa đăng nhập'}</strong></div><div><small>NGÀY TẠO</small><strong>{selected.createdAt || '—'}</strong></div></div><div className="detail-footer"><Button variant="secondary" onClick={() => setDialog(null)}>Đóng</Button>{canManage(selected) && <Button icon="settings" onClick={() => { setEditing(true); setDialog('form') }}>Chỉnh sửa</Button>}</div></section></div>}
    {dialog === 'lock' && selected && <div className="dialog-layer"><section className="confirm-dialog"><span className={selected.status === 'locked' ? 'confirm-icon green' : 'confirm-icon red'}><Icon name={selected.status === 'locked' ? 'check' : 'logout'} /></span><h2>{selected.status === 'locked' ? 'Mở khóa tài khoản?' : 'Khóa tài khoản?'}</h2><p>{selected.status === 'locked' ? `${selected.name} sẽ có thể đăng nhập và sử dụng hệ thống trở lại.` : `${selected.name} sẽ bị đăng xuất ngay và không thể đăng nhập cho đến khi được mở khóa.`}</p><div><Button variant="secondary" onClick={() => setDialog(null)}>Hủy bỏ</Button><Button onClick={() => void toggleLock()}>{selected.status === 'locked' ? 'Mở khóa' : 'Xác nhận khóa'}</Button></div></section></div>}
    {dialog === 'reset' && selected && <div className="dialog-layer"><section className="dialog account-dialog"><div className="dialog__header"><div><div className="eyebrow">ĐẶT LẠI MẬT KHẨU</div><h2>{selected.name}</h2><p>Tài khoản sẽ bị đăng xuất khỏi mọi thiết bị và phải đăng nhập bằng mật khẩu mới.</p></div><button className="icon-button" onClick={() => setDialog(null)}><Icon name="close" /></button></div>
      {formError && <div className="auth-alert"><Icon name="help" /><div><strong>Không thể đặt lại</strong><span>{formError}</span></div></div>}
      <form onSubmit={resetPassword}><div className="form-grid"><label className="field"><span>Mật khẩu mới *</span><input name="password" type="password" autoComplete="new-password" minLength={8} required /></label><label className="field"><span>Xác nhận mật khẩu *</span><input name="confirmation" type="password" autoComplete="new-password" minLength={8} required /></label></div><div className="dialog__footer"><Button variant="secondary" onClick={() => setDialog(null)}>Hủy bỏ</Button><Button type="submit" disabled={saving}>{saving ? 'Đang lưu...' : 'Đặt lại mật khẩu'}</Button></div></form></section></div>}
    {toast && <div className={`toast ${toast.error ? 'toast--error' : ''}`}><span><Icon name={toast.error ? 'help' : 'check'} /></span><div><strong>{toast.text}</strong><small>{toast.error ? 'Máy chủ từ chối thao tác.' : 'Đã lưu trên máy chủ.'}</small></div><button onClick={() => setToast(null)}><Icon name="close" /></button></div>}
  </div>
}
