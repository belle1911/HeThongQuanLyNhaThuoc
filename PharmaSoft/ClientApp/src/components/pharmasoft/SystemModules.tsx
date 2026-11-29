import { currentSession, fetchAudit, persistCollection, readCollection, reload, usePersistentState } from '@/lib/persist'
import { api, errorMessage, replaceToken } from '@/lib/api'
import { initialsOf } from '@/lib/today'
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Icon, IconName } from './App'
import { AUDIT_COLUMNS, exportToExcel } from '@/lib/excel'
import { Pagination, usePagination } from './Pagination'

type Notice={customerId?:string;id:number;type:string;title:string;description:string;time:string;date:string;read:boolean;icon:IconName;tone:string;record:string;detail:string}
const noticeTypes=['Tất cả loại','Đơn hàng được xác nhận','Đơn hàng đang giao','Đơn hàng mới','Hóa đơn mới','Thanh toán hoàn tất','Khuyến mãi','Thuốc sắp hết hàng','Thuốc sắp hết hạn','Thuốc đã hết hạn','Phiếu nhập mới','Phiếu xuất kho','Khách hàng mới','Cảnh báo hệ thống']
export function NotificationCenter({onUnreadChange,onNavigate,canEdit=true}:{onUnreadChange:(count:number)=>void;onNavigate:(route:string,target?:string)=>void;canEdit?:boolean}){
  const [allNotices,setNotices]=usePersistentState<Notice[]>('notices',[])
  // Nhân viên không cần xem thông báo riêng gửi cho từng khách hàng (khách chỉ nhận thông báo của mình từ server)
  const notices=useMemo(()=>canEdit?allNotices.filter(n=>!n.customerId):allNotices,[allNotices,canEdit])
  const [view,setView]=useState<'all'|'unread'|'read'>('all')
  const [type,setType]=useState('Tất cả loại')
  const [query,setQuery]=useState('')
  const [deleteTarget,setDeleteTarget]=useState<Notice|null>(null)
  const [toast,setToast]=useState('')
  const unread=notices.filter(n=>!n.read).length
  useEffect(()=>{onUnreadChange(unread)},[unread,onUnreadChange])
  const filtered=useMemo(()=>notices.filter(n=>(view==='all'||(view==='unread'?!n.read:n.read))&&(type==='Tất cả loại'||n.type===type)&&(n.title.toLowerCase().includes(query.toLowerCase())||n.description.toLowerCase().includes(query.toLowerCase()))),[notices,view,type,query])
  function markRead(id:number){
    // Khách hàng không sửa trực tiếp collection thông báo: đánh dấu đã đọc qua API riêng
    if(!canEdit){if(notices.some(n=>n.id===id&&!n.read))void api('/notices/read',{body:{ids:[id]}}).then(()=>reload('notices')).catch(()=>{});return}
    const updated=notices.map(n=>n.id===id?{...n,read:true}:n)
    if(notices.some(n=>n.id===id&&!n.read))onUnreadChange(Math.max(0,unread-1))
    setNotices(updated)
  }
  function openNotice(notice:Notice){
    markRead(notice.id)
    const text=`${notice.title} ${notice.description} ${notice.record}`
    const orderId=text.match(/\bDH[A-Z0-9-]+\b/i)?.[0]
    const invoiceId=text.match(/\bHD[A-Z0-9-]+\b/i)?.[0]
    if(notice.type.includes('Đơn hàng')||text.toLowerCase().includes('đơn hàng')){
      onNavigate('Đơn hàng & Hóa đơn',orderId||invoiceId||'')
    }else if(notice.type.includes('Hóa đơn')||notice.type.includes('Thanh toán')){
      onNavigate('Hóa đơn',invoiceId||'')
    }else if(notice.type.includes('Khuyến mãi')){
      const code=text.match(/\b(?:HEALTH10|VITAMIN20|GIAM50|KHACHMOI|TET2025)\b/i)?.[0]||''
      onNavigate('Khuyến mãi',code)
    }else if(notice.type.includes('Thuốc')){
      onNavigate('Quản lý kho',notice.description)
    }else if(notice.type.includes('nhập')){
      onNavigate('Nhập hàng')
    }else if(notice.type.includes('xuất')){
      onNavigate('Xuất hàng')
    }else if(notice.type.includes('Khách')){
      onNavigate('Khách hàng')
    }else{
      onNavigate('Cài đặt hệ thống')
    }
  }
  function notify(text:string){setToast(text);window.setTimeout(()=>setToast(''),2800)}
  return <div className="notification-module">
    <div className="notice-summary"><div className="card"><span className="notice-stat green"><Icon name="bell"/></span><div><small>Tổng thông báo</small><strong>{notices.length}</strong><em>Trong 7 ngày gần nhất</em></div></div><div className="card"><span className="notice-stat red"><Icon name="help"/></span><div><small>Chưa đọc</small><strong>{unread}</strong><em>Cần kiểm tra</em></div></div><div className="card"><span className="notice-stat blue"><Icon name="check"/></span><div><small>Đã đọc</small><strong>{notices.length-unread}</strong><em>Đã xem nội dung</em></div></div></div>
    <section className="card notice-center-card">
      <div className="notice-center-heading">
        <div><h2>Trung tâm thông báo</h2><p>Theo dõi cảnh báo kho, giao dịch và hoạt động hệ thống.</p></div>
        <Button variant="secondary" icon="check" onClick={()=>{if(canEdit)setNotices(current=>current.map(n=>n.customerId?n:{...n,read:true}));else void api('/notices/read',{body:{}}).then(()=>reload('notices')).catch(()=>{});notify('Đã đánh dấu tất cả là đã đọc')}}>Đánh dấu tất cả đã đọc</Button>
      </div>
      <div className="notice-toolbar">
        <div className="notice-view-tabs">
          <button className={view==='all'?'active':''} onClick={()=>setView('all')}>Tất cả <span>{notices.length}</span></button>
          <button className={view==='unread'?'active':''} onClick={()=>setView('unread')}>Chưa đọc <span>{unread}</span></button>
          <button className={view==='read'?'active':''} onClick={()=>setView('read')}>Đã đọc</button>
        </div>
        <div className="table-search"><Icon name="search" size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Tìm trong thông báo..."/></div>
        <select value={type} onChange={e=>setType(e.target.value)}>{noticeTypes.map(x=><option key={x}>{x}</option>)}</select>
      </div>
      <div className="notice-list">
        {filtered.map(notice=><article className={!notice.read?'unread':''} key={notice.id} onClick={()=>openNotice(notice)}>
          <span className={`notice-type-icon ${notice.tone}`}><Icon name={notice.icon}/></span>
          <div><div><strong>{notice.title}</strong>{!notice.read&&<i/>}</div><p>{notice.description}</p><small><span>{notice.type}</span> • {notice.time}</small></div>
          <div className="notice-actions">
            {!notice.read&&<button title="Đánh dấu đã đọc" onClick={e=>{e.stopPropagation();markRead(notice.id)}}><Icon name="check"/></button>}
            <button title="Xóa thông báo" className="delete" onClick={e=>{e.stopPropagation();if(!canEdit){notify('Bạn chỉ có thể đánh dấu thông báo đã đọc');return}setDeleteTarget(notice)}}><Icon name="close"/></button>
            <Icon name="chevron"/>
          </div>
        </article>)}
        {filtered.length===0&&<div className="empty-state"><div><Icon name="bell"/></div><strong>Không có thông báo</strong><span>Không tìm thấy thông báo phù hợp với bộ lọc.</span></div>}
      </div>
    </section>
    {deleteTarget&&<div className="dialog-layer"><section className="confirm-dialog"><span className="confirm-icon red"><Icon name="close"/></span><h2>Xóa thông báo?</h2><p>Thông báo “{deleteTarget.title}” sẽ bị xóa khỏi trung tâm thông báo.</p><div><Button variant="secondary" onClick={()=>setDeleteTarget(null)}>Hủy bỏ</Button><button className="danger-button" onClick={()=>{setNotices(notices.filter(n=>n.id!==deleteTarget.id));setDeleteTarget(null);notify('Đã xóa thông báo')}}>Xác nhận xóa</button></div></section></div>}
    {toast&&<div className="toast"><span><Icon name="check"/></span><div><strong>{toast}</strong><small>Trung tâm thông báo đã được cập nhật.</small></div><button onClick={()=>setToast('')}><Icon name="close"/></button></div>}
  </div>
}

type SettingsTab='general'|'pharmacy'|'invoice'|'inventory'|'notifications'|'profile'|'security'|'audit'
const settingsTabs:{id:SettingsTab;label:string;icon:IconName;description:string}[]=[
  {id:'general',label:'Cài đặt chung',icon:'settings',description:'Ngôn ngữ, tiền tệ và định dạng'},
  {id:'pharmacy',label:'Thông tin nhà thuốc',icon:'store',description:'Hồ sơ và thông tin liên hệ'},
  {id:'invoice',label:'Thiết lập hóa đơn',icon:'invoice',description:'Mẫu in và đánh số hóa đơn'},
  {id:'inventory',label:'Thiết lập kho',icon:'archive',description:'Tồn tối thiểu và hạn sử dụng'},
  {id:'notifications',label:'Thiết lập thông báo',icon:'bell',description:'Kênh và loại cảnh báo'},
  {id:'profile',label:'Hồ sơ người dùng',icon:'users',description:'Thông tin tài khoản cá nhân'},
  {id:'security',label:'Bảo mật',icon:'shield',description:'Mật khẩu và phiên đăng nhập'},
  {id:'audit',label:'Nhật ký hoạt động',icon:'clipboard',description:'Lịch sử thay đổi hệ thống'},
]
type AuditView={id:string;user:string;action:string;module:string;record:string;time:string;previous:string;next:string;ip:string}
const AUDIT_ACTIONS:Record<string,string>={CREATE:'Tạo mới',UPDATE:'Cập nhật',DELETE:'Xóa',SEED:'Khởi tạo',BULK:'Cập nhật hàng loạt',REPLACE:'Thay thế'}
const AUDIT_MODULES:Record<string,string>={products:'Quản lý thuốc',categories:'Danh mục thuốc',orders:'Đơn hàng',invoices:'Hóa đơn',returns:'Trả hàng',promotions:'Khuyến mãi',notices:'Thông báo','live-chat':'Chat dược sĩ','pos-customers':'Khách hàng POS','partners-customer':'Khách hàng','partners-employee':'Nhân viên','partners-supplier':'Nhà cung cấp','inventory-stock':'Tồn kho','inventory-receipts':'Nhập kho','inventory-issues':'Xuất kho','inventory-transfers':'Điều chuyển kho','inventory-stocktakes':'Kiểm kê',settings:'Cài đặt hệ thống'}
/** Nhật ký thật từ máy chủ (/api/audit). */
function useAuditRows(enabled:boolean){
  const [rows,setRows]=useState<AuditView[]>([])
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!enabled)return
    fetchAudit(300).then(list=>setRows(list.map(r=>({id:`LOG-${String(r.id).padStart(6,'0')}`,user:r.actor,action:AUDIT_ACTIONS[r.action]||r.action,module:AUDIT_MODULES[r.collection.split('.')[0]]||r.collection,record:r.summary||r.entityId||'—',time:r.at.replace('T',', '),previous:r.oldValue?r.oldValue.slice(0,120):'—',next:r.newValue?r.newValue.slice(0,120):'—',ip:'Máy chủ PHARMASOFT'})))).catch(reason=>setError(errorMessage(reason)))
  },[enabled])
  return{rows,error}
}
export function SystemSettings(){
  // Hồ sơ cá nhân = tài khoản đang đăng nhập
  const profile:NonNullable<ReturnType<typeof currentSession>>=currentSession()||{}
  const [tab,setTab]=useState<SettingsTab>('general')
  const [toast,setToast]=useState('')
  const [confirm,setConfirm]=useState<'sessions'|'security'|null>(null)
  const [passwordErrors,setPasswordErrors]=useState<Record<string,string>>({})
  const [auditQuery,setAuditQuery]=useState('')
  const [auditAction,setAuditAction]=useState('Tất cả thao tác')
  const [auditUser,setAuditUser]=useState('Tất cả người dùng')
  const [auditDetail,setAuditDetail]=useState<AuditView|null>(null)
  const audit=useAuditRows(tab==='audit')
  const auditRows=audit.rows
  const notify=(text:string)=>{setToast(text);window.setTimeout(()=>setToast(''),3000)}
  function save(e:FormEvent){e.preventDefault();notify('Đã lưu thay đổi cài đặt')}
  async function saveProfile(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const d=new FormData(e.currentTarget)
    try{const res=await api<{user:unknown}>('/auth/profile',{method:'PUT',body:{name:String(d.get('name')||''),phone:String(d.get('phone')||''),email:String(d.get('email')||'')}});window.dispatchEvent(new CustomEvent('pharmasoft:user-updated',{detail:res.user}));notify('Đã cập nhật hồ sơ')}
    catch(reason){notify(errorMessage(reason))}
  }
  const pendingPassword=useRef<{current:string;password:string}|null>(null)
  async function confirmPassword(){
    setConfirm(null)
    if(!pendingPassword.current)return
    try{const res=await api<{message:string;token?:string}>('/auth/change-password',{body:{currentPassword:pendingPassword.current.current,newPassword:pendingPassword.current.password}});replaceToken(res.token);setPasswordErrors({});notify(res.message)}
    catch(reason){setPasswordErrors({current:errorMessage(reason)})}
    pendingPassword.current=null
  }
  async function logoutOthers(){
    setConfirm(null)
    try{const res=await api<{message:string;token?:string}>('/auth/logout-others',{method:'POST'});replaceToken(res.token);notify(res.message)}catch(reason){notify(errorMessage(reason))}
  }
  function changePassword(e:FormEvent<HTMLFormElement>){e.preventDefault();const d=new FormData(e.currentTarget),current=String(d.get('current')),password=String(d.get('password')),confirmation=String(d.get('confirmation')),errors:Record<string,string>={};if(!current)errors.current='Vui lòng nhập mật khẩu hiện tại.';if(password.length<8||!/[A-Za-z]/.test(password)||!/\d/.test(password))errors.password='Mật khẩu mới cần ít nhất 8 ký tự, có cả chữ và số.';if(password===current&&password)errors.password='Mật khẩu mới phải khác mật khẩu hiện tại.';if(password!==confirmation)errors.confirmation='Mật khẩu xác nhận không khớp.';setPasswordErrors(errors);if(!Object.keys(errors).length){pendingPassword.current={current,password};setConfirm('security')}}
  const filteredAudit=auditRows.filter(r=>(r.user.toLowerCase().includes(auditQuery.toLowerCase())||r.record.toLowerCase().includes(auditQuery.toLowerCase())||r.id.toLowerCase().includes(auditQuery.toLowerCase()))&&(auditAction==='Tất cả thao tác'||r.action===auditAction)&&(auditUser==='Tất cả người dùng'||r.user===auditUser))
  return <div className="settings-shell">
    <aside className="settings-nav card"><div><strong>Cài đặt hệ thống</strong><small>Quản lý cấu hình PHARMASOFT</small></div>{settingsTabs.map(item=><button key={item.id} className={tab===item.id?'active':''} onClick={()=>setTab(item.id)}><span><Icon name={item.icon}/></span><div><strong>{item.label}</strong><small>{item.description}</small></div><Icon name="chevron" size={13}/></button>)}</aside>
    <main className="settings-content">
      <div className="settings-page-heading"><span><Icon name={settingsTabs.find(x=>x.id===tab)!.icon}/></span><div><h2>{settingsTabs.find(x=>x.id===tab)!.label}</h2><p>{settingsTabs.find(x=>x.id===tab)!.description}</p></div></div>
      {tab==='general'&&<SettingsForm title="Cấu hình chung" description="Thiết lập định dạng hiển thị mặc định cho toàn hệ thống." onSubmit={save} storageKey={tab}><div className="settings-form-grid"><label className="field"><span>Ngôn ngữ</span><select defaultValue="Tiếng Việt"><option>Tiếng Việt</option></select></label><label className="field"><span>Múi giờ</span><select defaultValue="GMT+7"><option>GMT+7 • Asia/Ho_Chi_Minh</option></select></label><label className="field"><span>Đơn vị tiền tệ</span><select defaultValue="VNĐ"><option>VNĐ • Việt Nam Đồng</option></select></label><label className="field"><span>Định dạng tiền</span><select defaultValue="1.000.000 VNĐ"><option>1.000.000 VNĐ</option><option>VNĐ 1.000.000</option></select></label><label className="field"><span>Định dạng ngày</span><select defaultValue="DD/MM/YYYY"><option>DD/MM/YYYY</option><option>YYYY-MM-DD</option></select></label><label className="field"><span>Định dạng giờ</span><select defaultValue="24 giờ"><option>24 giờ</option><option>12 giờ</option></select></label></div></SettingsForm>}
      {tab==='pharmacy'&&<SettingsForm title="Hồ sơ nhà thuốc" description="Thông tin này được sử dụng trên hóa đơn và tài liệu in." onSubmit={save} storageKey={tab}><div className="pharmacy-logo-row"><div className="pharmacy-logo"><Icon name="store" size={27}/></div><div><strong>Logo nhà thuốc</strong><small>PNG hoặc JPG, khuyến nghị 512 × 512px</small><button type="button">Thay đổi logo</button></div></div><div className="settings-form-grid"><label className="field field--wide"><span>Tên nhà thuốc *</span><input defaultValue="NHÀ THUỐC PHARMASOFT TRUNG TÂM" required/></label><label className="field field--wide"><span>Địa chỉ *</span><input defaultValue="128 Nguyễn Thị Minh Khai, Phường 6, Quận 3, TP.HCM" required/></label><label className="field"><span>Số điện thoại</span><input defaultValue="1900 1234"/></label><label className="field"><span>Email</span><input type="email" defaultValue="lienhe@pharmasoft.vn"/></label><label className="field"><span>Mã số thuế</span><input defaultValue="0312345678"/></label><label className="field"><span>Số giấy phép</span><input defaultValue="GPP-HCM-2025-0286"/></label></div></SettingsForm>}
      {tab==='invoice'&&<SettingsForm title="Thiết lập hóa đơn" description="Cấu hình mã số, nội dung và tùy chọn in hóa đơn." onSubmit={save} storageKey={tab}><div className="settings-form-grid"><label className="field"><span>Tiền tố hóa đơn</span><input defaultValue="HD"/></label><label className="field"><span>Số bắt đầu</span><input defaultValue="000001"/></label><label className="field"><span>Khổ giấy in</span><select defaultValue="K80"><option>K80 • Máy in nhiệt</option><option>A5</option><option>A4</option></select></label><label className="field"><span>Số bản in mặc định</span><input type="number" defaultValue="1"/></label><label className="field field--wide"><span>Nội dung cuối hóa đơn</span><textarea defaultValue="Cảm ơn Quý khách đã mua hàng tại PHARMASOFT!"/></label></div><ToggleRows items={['Hiển thị logo trên hóa đơn','Hiển thị mã QR tra cứu','Tự động in sau thanh toán','Cho phép in lại hóa đơn']} defaults={[true,true,false,true]}/></SettingsForm>}
      {tab==='inventory'&&<SettingsForm title="Thiết lập quản lý kho" description="Cấu hình quy tắc tồn kho và cảnh báo hạn sử dụng." onSubmit={save} storageKey={tab}><div className="settings-form-grid"><label className="field"><span>Ngưỡng tồn kho tối thiểu mặc định</span><input type="number" defaultValue="20"/></label><label className="field"><span>Cảnh báo hết hạn trước</span><div className="field__suffix"><input type="number" defaultValue="90"/><span>Ngày</span></div></label><label className="field"><span>Kho bán hàng mặc định</span><select><option>Kho trung tâm</option><option>Kho chi nhánh 02</option></select></label><label className="field"><span>Phương pháp xuất kho</span><select><option>FEFO • Hạn gần nhất trước</option><option>FIFO • Nhập trước xuất trước</option></select></label></div><ToggleRows items={['Không cho phép bán âm kho','Chặn bán lô thuốc hết hạn','Tự động ưu tiên lô theo FEFO','Yêu cầu duyệt chênh lệch kiểm kê']} defaults={[true,true,true,true]}/></SettingsForm>}
      {tab==='notifications'&&<SettingsForm title="Thiết lập thông báo" description="Chọn cảnh báo và kênh nhận thông báo." onSubmit={save} storageKey={tab}><div className="notification-channel-grid"><div><span><Icon name="bell"/></span><div><strong>Thông báo trong ứng dụng</strong><small>Hiển thị tại trung tâm thông báo</small></div><label className="switch"><input type="checkbox" defaultChecked/><i/></label></div><div><span><Icon name="file"/></span><div><strong>Thông báo qua email</strong><small>Gửi đến admin@pharmasoft.vn</small></div><label className="switch"><input type="checkbox" defaultChecked/><i/></label></div></div><div className="setting-section-label">LOẠI THÔNG BÁO</div><ToggleRows items={['Thuốc sắp hết hàng','Thuốc sắp hết hạn','Thuốc đã hết hạn','Hóa đơn và thanh toán','Phiếu nhập / xuất chờ duyệt','Khách hàng mới','Cảnh báo bảo mật hệ thống']} defaults={[true,true,true,true,true,false,true]}/></SettingsForm>}
      {tab==='profile'&&<SettingsForm title="Hồ sơ cá nhân" description="Quản lý thông tin hiển thị của tài khoản hiện tại." onSubmit={saveProfile}><div className="profile-settings-head"><span className="avatar large-avatar">{profile.initials||initialsOf(profile.name||'')}</span><div><strong>{profile.name||'—'}</strong><small>{profile.roleLabel||'—'} • {profile.id||'—'}</small><button type="button">Thay đổi ảnh đại diện</button></div></div><div className="settings-form-grid"><label className="field"><span>Họ và tên</span><input name="name" defaultValue={profile.name||''}/></label><label className="field"><span>Số điện thoại</span><input name="phone" defaultValue={profile.phone||''}/></label><label className="field"><span>Email</span><input name="email" type="email" defaultValue={profile.email||''}/></label><label className="field"><span>Vai trò</span><input value={profile.roleLabel||''} disabled/></label></div></SettingsForm>}
      {tab==='security'&&<div className="settings-security-grid"><section className="card settings-panel"><div className="settings-panel-heading"><div><h3>Thay đổi mật khẩu</h3><p>Cập nhật mật khẩu đăng nhập của tài khoản.</p></div></div><form onSubmit={changePassword}><div className="security-form"><label className="field"><span>Mật khẩu hiện tại</span><input name="current" type="password"/>{passwordErrors.current&&<small className="field__error">{passwordErrors.current}</small>}</label><label className="field"><span>Mật khẩu mới</span><input name="password" type="password"/>{passwordErrors.password&&<small className="field__error">{passwordErrors.password}</small>}</label><label className="field"><span>Xác nhận mật khẩu mới</span><input name="confirmation" type="password"/>{passwordErrors.confirmation&&<small className="field__error">{passwordErrors.confirmation}</small>}</label></div><div className="settings-panel-footer"><Button type="submit">Cập nhật mật khẩu</Button></div></form></section><section className="card settings-panel"><div className="settings-panel-heading"><div><h3>Xác thực và phiên đăng nhập</h3><p>Tăng cường bảo vệ tài khoản quản trị.</p></div></div><div className="security-options"><div><span><Icon name="shield"/></span><div><strong>Xác thực hai bước</strong><small>Chưa hỗ trợ trong phiên bản này</small></div><button disabled title="Chức năng sẽ phát triển ở phiên bản sau">Sắp ra mắt</button></div><div><span><Icon name="users"/></span><div><strong>Phiên đăng nhập</strong><small>Kết thúc phiên trên các thiết bị khác</small></div><button className="danger-text" onClick={()=>setConfirm('sessions')}>Đăng xuất thiết bị khác</button></div></div></section></div>}
      {tab==='audit'&&audit.error&&<div className="auth-alert"><Icon name="help"/><div><strong>Không tải được nhật ký</strong><span>{audit.error}</span></div></div>}{tab==='audit'&&<AuditLog rows={filteredAudit} users={[...new Set(auditRows.map(r=>r.user))]} actions={[...new Set(auditRows.map(r=>r.action))]} query={auditQuery} setQuery={setAuditQuery} action={auditAction} setAction={setAuditAction} user={auditUser} setUser={setAuditUser} onDetail={setAuditDetail}/>}
    </main>
    {confirm==='security'&&<div className="dialog-layer"><section className="confirm-dialog"><span className="confirm-icon green"><Icon name="shield"/></span><h2>Xác nhận đổi mật khẩu?</h2><p>Các thiết bị khác đang đăng nhập tài khoản này sẽ bị đăng xuất.</p><div><Button variant="secondary" onClick={()=>setConfirm(null)}>Hủy bỏ</Button><Button onClick={()=>void confirmPassword()}>Xác nhận thay đổi</Button></div></section></div>}
    {confirm==='sessions'&&<div className="dialog-layer"><section className="confirm-dialog"><span className="confirm-icon red"><Icon name="logout"/></span><h2>Đăng xuất tất cả thiết bị?</h2><p>Tất cả phiên đăng nhập khác sẽ bị kết thúc. Thiết bị hiện tại vẫn được giữ đăng nhập.</p><div><Button variant="secondary" onClick={()=>setConfirm(null)}>Hủy bỏ</Button><button className="danger-button" onClick={()=>void logoutOthers()}>Đăng xuất thiết bị</button></div></section></div>}
    {auditDetail&&<div className="dialog-layer"><section className="dialog audit-detail-dialog"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT NHẬT KÝ</div><h2>{auditDetail.id}</h2><p>{auditDetail.time}</p></div><button className="icon-button" onClick={()=>setAuditDetail(null)}><Icon name="close"/></button></div><div className="audit-actor"><span className="avatar">{auditDetail.user==='Hệ thống'?'HT':auditDetail.user.split(' ').slice(-2).map(x=>x[0]).join('')}</span><div><small>NGƯỜI THỰC HIỆN</small><strong>{auditDetail.user}</strong><p>IP: {auditDetail.ip}</p></div><Badge kind="ok">{auditDetail.action}</Badge></div><div className="audit-record"><small>BẢN GHI BỊ ẢNH HƯỞNG</small><strong>{auditDetail.record}</strong><span>{auditDetail.module}</span></div><div className="audit-change"><div><small>GIÁ TRỊ TRƯỚC</small><p>{auditDetail.previous}</p></div><Icon name="chevron"/><div><small>GIÁ TRỊ SAU</small><p>{auditDetail.next}</p></div></div><div className="dialog__footer report-footer"><Button onClick={()=>setAuditDetail(null)}>Đóng</Button></div></section></div>}
    {toast&&<div className="toast"><span><Icon name="check"/></span><div><strong>{toast}</strong><small>Dữ liệu được lưu trên máy chủ.</small></div><button onClick={()=>setToast('')}><Icon name="close"/></button></div>}
  </div>
}

/** Form cài đặt: giá trị các ô được lưu vào collection "settings" (theo thứ tự ô trong form) và nạp lại khi mở trang. */
function SettingsForm({title,description,onSubmit,storageKey,children}:{title:string;description:string;onSubmit:(e:FormEvent<HTMLFormElement>)=>void;storageKey?:string;children:React.ReactNode}){
  const formRef=useRef<HTMLFormElement>(null)
  const fields=()=>Array.from(formRef.current?.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea')||[]).filter(el=>!el.disabled&&el.type!=='file')
  useEffect(()=>{
    if(!storageKey)return
    const saved=readCollection<Record<string,Array<string|boolean>>>('settings',{})[storageKey]
    if(!Array.isArray(saved))return
    fields().forEach((el,i)=>{const v=saved[i];if(v===undefined)return;if(el instanceof HTMLInputElement&&el.type==='checkbox')el.checked=Boolean(v);else el.value=String(v)})
  },[storageKey])
  function submit(e:FormEvent<HTMLFormElement>){
    if(storageKey){
      const values=fields().map(el=>el instanceof HTMLInputElement&&el.type==='checkbox'?el.checked:el.value)
      persistCollection('settings',{...readCollection<Record<string,unknown>>('settings',{}),[storageKey]:values})
    }
    onSubmit(e)
  }
  return <section className="card settings-panel"><div className="settings-panel-heading"><div><h3>{title}</h3><p>{description}</p></div></div><form ref={formRef} onSubmit={submit}><div className="settings-form-body">{children}</div><div className="settings-panel-footer"><span><Icon name="help"/>{storageKey?'Cài đặt được lưu trên máy chủ cho toàn hệ thống.':'Thông tin được cập nhật vào tài khoản của bạn.'}</span><Button type="submit">Lưu thay đổi</Button></div></form></section>}
function ToggleRows({items,defaults}:{items:string[];defaults:boolean[]}){return <div className="toggle-rows">{items.map((item,i)=><div key={item}><div><strong>{item}</strong><small>{i%2===0?'Nhận cảnh báo và áp dụng tự động khi đủ điều kiện.':'Có thể thay đổi theo nhu cầu vận hành.'}</small></div><label className="switch"><input type="checkbox" defaultChecked={defaults[i]}/><i/></label></div>)}</div>}
function AuditLog({rows,users,actions,query,setQuery,action,setAction,user,setUser,onDetail}:{rows:AuditView[];users:string[];actions:string[];query:string;setQuery:(x:string)=>void;action:string;setAction:(x:string)=>void;user:string;setUser:(x:string)=>void;onDetail:(x:AuditView)=>void}){const pg=usePagination(rows,`${query}|${action}|${user}`);const handleExport=()=>exportToExcel(AUDIT_COLUMNS,rows.map(r=>({time:r.time,actor:r.user,action:r.action,module:r.module,detail:`${r.record} (${r.id}): ${r.previous} → ${r.next}`})),'nhat-ky-hoat-dong');return <section className="card audit-panel"><div className="settings-panel-heading"><div><h3>Nhật ký hoạt động</h3><p>Theo dõi hành động và thay đổi dữ liệu quan trọng.</p></div><Button variant="secondary" icon="download" onClick={handleExport}>Xuất Excel</Button></div><div className="audit-filters"><div className="table-search"><Icon name="search" size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Tìm người dùng, mã bản ghi..."/></div><select value={action} onChange={e=>setAction(e.target.value)}><option>Tất cả thao tác</option>{actions.map(a=><option key={a}>{a}</option>)}</select><select value={user} onChange={e=>setUser(e.target.value)}><option>Tất cả người dùng</option>{users.map(u=><option key={u}>{u}</option>)}</select></div><div className="table-wrap"><table className="audit-table"><thead><tr><th>STT</th><th>THỜI GIAN</th><th>NGƯỜI THỰC HIỆN</th><th>THAO TÁC</th><th>PHÂN HỆ</th><th>BẢN GHI ẢNH HƯỞNG</th><th>THAY ĐỔI</th><th /></tr></thead><tbody>{pg.items.map((row,i)=><tr key={row.id}><td className="stt-cell">{pg.start+i+1}</td><td><strong>{row.time.split(', ')[0]}</strong><small>{row.time.split(', ')[1]}</small></td><td><div className="audit-user"><span>{row.user==='Hệ thống'?'HT':row.user.split(' ').slice(-2).map(x=>x[0]).join('')}</span><strong>{row.user}</strong></div></td><td><Badge kind={row.action==='Đăng nhập'||row.action==='Sao lưu'?'neutral':'ok'}>{row.action}</Badge></td><td>{row.module}</td><td><strong>{row.record}</strong><small>{row.id}</small></td><td><span className="audit-change-preview">{row.previous} → {row.next}</span></td><td><button className="mini-action" onClick={()=>onDetail(row)}>Chi tiết <Icon name="chevron"/></button></td></tr>)}</tbody></table></div><Pagination page={pg.page} totalPages={pg.totalPages} total={rows.length} shown={pg.items.length} noun="nhật ký" onPage={pg.setPage}/></section>}
