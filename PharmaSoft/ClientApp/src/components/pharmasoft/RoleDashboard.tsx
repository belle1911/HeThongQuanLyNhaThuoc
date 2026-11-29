import { FormEvent, useRef, useState } from 'react'
import { Button, Icon, IconName } from './App'
import { SessionUser } from './roles'
import { api, errorMessage } from '@/lib/api'
import { OTPModal } from './OTPModal'
import { deriveStatus, isExpired, useDemoCommerce } from './DemoCommerce'
import { readCollection, useCollection } from '@/lib/persist'
import { nowTimeVN, todayISO, vnToISO } from '@/lib/today'

const content={
  pharmacist:{title:'Bảng điều hành dược sĩ',subtitle:'Theo dõi thuốc, khách hàng và hoạt động tư vấn trong ca.',stats:[['Thuốc cần kiểm tra','12','archive','amber'],['Khách hàng hôm nay','48','customers','blue'],['Đơn đã xử lý','72','invoice','green'],['Cảnh báo hạn dùng','8','calendar','orange']],tasks:[['Kiểm tra thuốc sắp hết','Quản lý thuốc'],['Mở quầy bán hàng','Bán hàng'],['Tra cứu thuốc','Chatbot tư vấn thuốc']]},
  cashier:{title:'Bảng điều hành thu ngân',subtitle:'Quản lý giao dịch bán hàng và thanh toán trong ca.',stats:[['Doanh thu ca','18.640.000 VNĐ','activity','green'],['Đơn đã thanh toán','86','invoice','blue'],['Chưa thanh toán','3','help','amber'],['Khách hàng đã lưu','12','customers','purple']],tasks:[['Bắt đầu bán hàng','Bán hàng'],['Kiểm tra hóa đơn','Hóa đơn'],['Tra cứu khách hàng','Khách hàng']]},
  warehouse:{title:'Bảng điều hành kho',subtitle:'Theo dõi nhập, xuất, kiểm kê và cảnh báo tồn kho.',stats:[['Phiếu nhập chờ xác nhận','4','download','blue'],['Phiếu xuất chờ duyệt','3','box','purple'],['Sản phẩm sắp hết','12','archive','amber'],['Lô sắp hết hạn','8','calendar','orange']],tasks:[['Tạo phiếu nhập','Nhập hàng'],['Tạo phiếu xuất','Xuất hàng'],['Bắt đầu kiểm kê','Kiểm kê kho']]},
  doctor:{title:'Bảng điều hành bác sĩ',subtitle:'Theo dõi hội thoại tư vấn với khách hàng.',stats:[['Tin nhắn chờ phản hồi','0','bell','amber'],['Tổng tin nhắn','0','doctor','green'],['Tin nhắn khách hàng','0','customers','blue'],['Phản hồi của bác sĩ','0','check','purple']],tasks:[['Mở cổng bác sĩ','Chat bác sĩ'],['Xem thông báo','Thông báo'],['Xem hồ sơ của tôi','Hồ sơ cá nhân']]},
  customer:{title:'Xin chào',subtitle:'Mua thuốc, theo dõi đơn hàng và trao đổi với dược sĩ, bác sĩ.',stats:[['Điểm tích lũy','2.840','percent','green'],['Hạng thành viên','Vàng','shield','amber'],['Hóa đơn gần đây','6','invoice','blue'],['Thông báo mới','2','bell','purple']],tasks:[['Tra cứu thuốc','Chatbot tư vấn thuốc'],['Chat với bác sĩ','Chat bác sĩ'],['Xem hồ sơ của tôi','Hồ sơ cá nhân']]},
}
type CommerceData=ReturnType<typeof useDemoCommerce>
/** Giá trị thật cho các ô thống kê, theo nhãn của ô. */
function liveStats(user:SessionUser,products:CommerceData['products'],orders:CommerceData['orders']):Record<string,string>{
  const today=todayISO()
  const active=orders.filter(o=>o.orderStatus!=='Đã hủy')
  const todayOrders=active.filter(o=>vnToISO(o.createdAt)===today)
  const isPaid=(o:CommerceData['orders'][number])=>o.paymentStatus==='Đã thanh toán'||o.paymentStatus==='Hoàn tiền một phần'
  const lowStock=products.filter(p=>!isExpired(p.expiry)&&p.stock<p.minimum).length
  const expiryWarnings=products.filter(p=>['Đã hết hạn','Sắp hết hạn'].includes(deriveStatus(p))).length
  const money=(v:number)=>`${Math.round(v).toLocaleString('vi-VN')} VNĐ`
  if(user.role==='pharmacist')return{
    'Thuốc cần kiểm tra':String(lowStock),
    'Khách hàng hôm nay':String(new Set(todayOrders.map(o=>o.customerId)).size),
    'Đơn đã xử lý':String(todayOrders.length),
    'Cảnh báo hạn dùng':String(expiryWarnings),
  }
  if(user.role==='cashier')return{
    // Doanh thu ca = các đơn POS hôm nay do chính thu ngân này bán
    'Doanh thu ca':money(todayOrders.filter(o=>o.employee===user.name&&isPaid(o)).reduce((sum,o)=>sum+o.total,0)),
    'Đơn đã thanh toán':String(todayOrders.filter(isPaid).length),
    'Chưa thanh toán':String(active.filter(o=>['Chưa thanh toán','Chờ xác nhận'].includes(o.paymentStatus)).length),
    'Khách hàng đã lưu':String(readCollection<unknown[]>('pos-customers',[]).length),
  }
  if(user.role==='warehouse'){
    const receipts=readCollection<Array<{status:string}>>('inventory-receipts',[])
    const issues=readCollection<Array<{status:string}>>('inventory-issues',[])
    const batches=readCollection<Array<{expiry:string}>>('inventory-stock',[])
    const nearExpiry=batches.filter(b=>{const iso=vnToISO(b.expiry);if(!iso||iso<today)return false;return (new Date(iso).getTime()-new Date(today).getTime())/86400000<=90}).length
    return{
      'Phiếu nhập chờ xác nhận':String(receipts.filter(r=>r.status==='Chờ xác nhận').length),
      'Phiếu xuất chờ duyệt':String(issues.filter(r=>r.status==='Chờ duyệt').length),
      'Sản phẩm sắp hết':String(lowStock),
      'Lô sắp hết hạn':String(nearExpiry),
    }
  }
  if(user.role==='doctor'){
    const messages=readCollection<Array<{sender:string}>>('live-chat',[])
    const lastDoctor=messages.map(m=>m.sender).lastIndexOf('doctor')
    return{
      'Tin nhắn chờ phản hồi':String(messages.slice(lastDoctor+1).filter(m=>m.sender==='customer').length),
      'Tổng tin nhắn':String(messages.length),
      'Tin nhắn khách hàng':String(messages.filter(m=>m.sender==='customer').length),
      'Phản hồi của bác sĩ':String(messages.filter(m=>m.sender==='doctor').length),
    }
  }
  if(user.role==='customer'){
    const customers=readCollection<Array<{name:string;phone:string;level:string;points:number}>>('pos-customers',[])
    const digits=(s:string)=>s.replace(/\D/g,'')
    const profile=customers.find(c=>digits(c.phone)===digits(user.phone))||customers.find(c=>c.name===user.name)
    const notices=readCollection<Array<{read:boolean}>>('notices',[])
    return{
      'Điểm tích lũy':profile?profile.points.toLocaleString('vi-VN'):'0',
      'Hạng thành viên':profile?.level||'Thành viên',
      'Hóa đơn gần đây':String(orders.filter(o=>o.customerId===user.id||digits(o.phone)===digits(user.phone)).length),
      'Thông báo mới':String(notices.filter(n=>!n.read).length),
    }
  }
  return {}
}
export function RoleDashboard({user,onNavigate}:{user:SessionUser;onNavigate:(route:string)=>void}){
  const commerce=useDemoCommerce()
  // Đăng ký theo dõi để số liệu tự cập nhật khi dữ liệu trên máy chủ thay đổi
  useCollection('live-chat',[]);useCollection('pos-customers',[]);useCollection('notices',[]);useCollection('inventory-receipts',[]);useCollection('inventory-issues',[]);useCollection('inventory-stock',[])
  const data=content[user.role as keyof typeof content]
  if(!data)return null
  // Mọi số liệu tính từ dữ liệu trên máy chủ
  const live=liveStats(user,commerce.products,commerce.orders)
  const stats=data.stats.map(item=>item[0] in live?[item[0],live[item[0]],item[2],item[3]]:item)
  const updatedLabel=`Cập nhật lúc ${nowTimeVN()}`
  const title=user.role==='customer'?`Xin chào, ${user.name}`:data.title
  return <div className="role-dashboard"><section className="role-welcome"><div><span className="role-welcome-avatar">{user.initials}</span><div><div className="eyebrow">{user.roleLabel.toUpperCase()}</div><h2>{title}</h2><p>{data.subtitle}</p></div></div><span className="role-session"><i/> Đang trong phiên làm việc</span></section><section className="role-dashboard-stats">{stats.map(item=><div className="card" key={item[0]}><span className={`role-stat-icon ${item[3]}`}><Icon name={item[2] as IconName}/></span><div><small>{item[0]}</small><strong>{item[1]}</strong><em>{updatedLabel}</em></div></div>)}</section><section className="role-dashboard-grid"><div className="card role-tasks"><div><h3>Thao tác nhanh</h3><p>Các chức năng thường dùng theo quyền {user.roleLabel}.</p></div>{data.tasks.map(task=><button key={task[0]} onClick={()=>onNavigate(task[1])}><span><Icon name="activity"/></span><div><strong>{task[0]}</strong><small>Mở phân hệ {task[1]}</small></div><Icon name="chevron"/></button>)}</div><div className="card role-permissions"><div><h3>Quyền truy cập của bạn</h3><p>{user.description}</p></div><div>{user.menus.filter(x=>x!=='Tổng quan').map(route=><span key={route}><Icon name="check"/>{route}</span>)}</div></div></section></div>
}
export function UserProfile({user,onUpdated}:{user:SessionUser;onUpdated:(user:SessionUser)=>void}){
  const [editing,setEditing]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false)
  const [otpOpen,setOtpOpen]=useState(false)
  const avatar=user.avatar||null
  const phoneVerified=Boolean(user.phoneVerified)
  const avatarInputRef=useRef<HTMLInputElement>(null)

  /** Ảnh đại diện: thu nhỏ về 256px (JPEG) rồi lưu lên máy chủ qua /api/auth/profile. */
  function handleAvatar(e:React.ChangeEvent<HTMLInputElement>){
    const file=e.target.files?.[0]
    e.target.value=''
    if(!file)return
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)){setError('Chỉ hỗ trợ ảnh JPG, PNG hoặc WebP.');return}
    const url=URL.createObjectURL(file),image=new Image()
    image.onload=async()=>{
      const scale=Math.min(1,256/Math.max(image.width,image.height)),canvas=document.createElement('canvas')
      canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale)
      canvas.getContext('2d')?.drawImage(image,0,0,canvas.width,canvas.height)
      URL.revokeObjectURL(url)
      try{const res=await api<{user:SessionUser}>('/auth/profile',{method:'PUT',body:{avatar:canvas.toDataURL('image/jpeg',0.85)}});onUpdated(res.user);setMessage('Đã cập nhật ảnh đại diện.');setError('')}
      catch(reason){setError(errorMessage(reason))}
    }
    image.onerror=()=>{URL.revokeObjectURL(url);setError('Không đọc được ảnh này.')}
    image.src=url
  }
  async function removeAvatar(){
    try{const res=await api<{user:SessionUser}>('/auth/profile',{method:'PUT',body:{removeAvatar:true}});onUpdated(res.user);setMessage('Đã xóa ảnh đại diện.')}catch(reason){setError(errorMessage(reason))}
  }

  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setMessage('');setError('')
    const data=new FormData(event.currentTarget),name=String(data.get('name')||'').trim(),phone=String(data.get('phone')||'').trim(),email=String(data.get('email')||'').trim()
    if(!name){setError('Họ tên không được để trống.');return}
    setSaving(true)
    try{
      const res=await api<{user:SessionUser}>('/auth/profile',{method:'PUT',body:{name,phone,email}})
      onUpdated(res.user);setEditing(false);setMessage('Hồ sơ đã được lưu trên máy chủ.')
    }catch(reason){setError(errorMessage(reason))}finally{setSaving(false)}
  }
  return <div className="user-profile-page">
    <section className="card profile-hero">
      <input ref={avatarInputRef} type="file" accept="image/*" onChange={handleAvatar} style={{display:'none'}}/>
      <span onClick={()=>avatarInputRef.current?.click()} style={{cursor:'pointer',overflow:'hidden',display:'flex',alignItems:'center',justifyContent:'center'}} title="Nhấn để đổi ảnh đại diện">
        {avatar ? <img src={avatar} alt="Avatar" style={{width:'100%',height:'100%',objectFit:'cover'}}/> : user.initials}
      </span>
      <div><div className="eyebrow">HỒ SƠ TÀI KHOẢN</div><h2>{user.name}</h2><p>{user.roleLabel} • {user.id}</p></div>
      <div style={{display:'flex',gap:8}}>
        {avatar&&<Button variant="secondary" icon="close" onClick={()=>void removeAvatar()}>Xóa ảnh</Button>}<Button variant="secondary" icon="shield" onClick={()=>setOtpOpen(true)}>{phoneVerified?'Xác thực lại SĐT':'Xác thực SĐT (OTP)'}</Button>
        <Button variant="secondary" icon="settings" onClick={()=>{setEditing(!editing);setError('')}}>{editing?'Đóng':'Chỉnh sửa hồ sơ'}</Button>
      </div>
    </section>
    {message&&<div className="profile-save-message">{message}</div>}
    {error&&<div className="auth-alert"><Icon name="help"/><div><strong>Không thể lưu hồ sơ</strong><span>{error}</span></div></div>}
    {editing&&<form className="card profile-edit-form" onSubmit={save}><label className="field"><span>Họ và tên</span><input name="name" defaultValue={user.name}/></label><label className="field"><span>Email</span><input name="email" type="email" defaultValue={user.email}/></label><label className="field"><span>Số điện thoại</span><input name="phone" defaultValue={user.phone}/></label><Button type="submit" disabled={saving}>{saving?'Đang lưu...':'Lưu hồ sơ'}</Button></form>}
    <section className="profile-info-grid">
      <div className="card"><small>TÊN ĐĂNG NHẬP</small><strong>{user.username}</strong></div>
      <div className="card"><small>EMAIL</small><strong>{user.email}</strong></div>
      <div className="card"><small>SỐ ĐIỆN THOẠI</small><strong>{user.phone}</strong>{phoneVerified&&<small style={{color:'#16834a',fontWeight:600}}>✓ Đã xác thực OTP</small>}</div>
      <div className="card"><small>VAI TRÒ</small><strong>{user.roleLabel}</strong></div>
      <div className="card"><small>NGÀY TẠO</small><strong>{user.createdAt||'—'}</strong></div>
      <div className="card"><small>ĐĂNG NHẬP GẦN NHẤT</small><strong>{user.lastLoginAt||'—'}</strong></div>
    </section>
    <section className="card profile-permission-card"><h3>Phạm vi quyền truy cập</h3><p>{user.description}</p><div>{user.menus.map(route=><span key={route}><Icon name="check"/>{route}</span>)}</div></section>
    {otpOpen&&<OTPModal defaultPhone={user.phone} onVerified={(p)=>{setOtpOpen(false);setMessage(`Đã xác thực thành công số điện thoại ${p} qua OTP!`)}} onClose={()=>setOtpOpen(false)}/>}
  </div>
}
