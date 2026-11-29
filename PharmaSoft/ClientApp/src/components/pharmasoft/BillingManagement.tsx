import { usePersistentState } from '@/lib/persist'
import { FormEvent, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Icon } from './App'
import { canCancelOrder, DemoOrder, DemoProduct, useDemoCommerce } from './DemoCommerce'
import { EmailSender } from './EmailSender'
import { buildInvoiceHtml, printElement, printHtmlDirect, printOrderInvoice } from '@/lib/print'
import { exportToExcel, INVOICE_COLUMNS } from '@/lib/excel'
import { ProductImage } from './ProductImage'
import { Pagination, usePagination } from './Pagination'
import { currentSession, reload, useCollection } from '@/lib/persist'
import { api, errorMessage } from '@/lib/api'
import { APPLIES_NEW_CUSTOMER, APPLIES_PRODUCTS, APPLIES_WHOLE, CATEGORY_PREFIX, effectiveStatus, Promotion } from '@/lib/promotions'
import { nowTimeVN, todayVN, vnToISO } from '@/lib/today'

type Tab='invoices'|'promotions'|'returns'
type InvoiceItem={id:string;name:string;unit:string;quantity:number;price:number;discount:number;returned:number}
type Invoice={id:string;date:string;time:string;customer:string;phone:string;employee:string;payment:string;status:string;items:InvoiceItem[];order?:DemoOrder}
type ReturnRecord={id:string;invoiceId:string;productId?:string;date:string;customer:string;employee:string;medicine:string;quantity:number;reason:string;refund:number;status:string}
const money=(v:number)=>`${Math.round(v).toLocaleString('vi-VN')} VNĐ`
// Hóa đơn gắn với đơn hàng: dùng đúng số tiền khách trả (đã trừ mã khuyến mãi, cộng phí giao hàng)
const invoiceTotal=(invoice:Invoice)=>invoice.order?invoice.order.total:invoice.items.reduce((sum,item)=>sum+item.quantity*item.price*(1-item.discount/100),0)
const RETURNABLE_STATUSES=['Đã thanh toán','Hoàn tiền một phần']
/** Lỗi của ngày DD/MM/YYYY: sai định dạng hoặc ngày không có thật (vd 31/02/2027). Rỗng nếu hợp lệ. */
function dateError(value:string,label:string):string{
  const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim())
  if(!m)return `${label} phải có dạng DD/MM/YYYY.`
  const d=Number(m[1]),mo=Number(m[2]),y=Number(m[3]),date=new Date(y,mo-1,d)
  return date.getFullYear()===y&&date.getMonth()===mo-1&&date.getDate()===d?'':`${label} ${value.trim()} không tồn tại.`
}
/** Số lượng đã trả hoặc đang chờ duyệt trả của một dòng hàng (phiếu bị từ chối không tính). */
function returnedQuantity(returns:ReturnRecord[],invoiceId:string,item:{id:string;name:string}){
  return returns.filter(r=>r.invoiceId===invoiceId&&r.status!=='Đã từ chối'&&(r.productId?r.productId===item.id:r.medicine===item.name)).reduce((sum,r)=>sum+r.quantity,0)
}
/** [nhãn, giá trị, icon, màu, chú thích] của một ô tổng quan */
type SummaryCard=[string,string,string,string,string]
function SummaryCards({className,cards}:{className:string;cards:SummaryCard[]}){
  return <div className={className}>{cards.map(x=><div className="card" key={x[0]}><span className={`billing-stat ${x[3]}`}><Icon name={x[2] as any}/></span><div><small>{x[0]}</small><strong>{x[1]}</strong><em>{x[4]}</em></div></div>)}</div>
}
const statusKind=(status:string)=>status.includes('Đã thanh toán')||status==='Đang hoạt động'||status==='Đã duyệt'?'ok':status.includes('hủy')||status.includes('từ chối')?'danger':'warning'

export function BillingManagement({initialTab,initialRecord}:{initialTab:Tab;initialRecord?:string}){
  const commerce=useDemoCommerce()
  const [tab,setTab]=useState<Tab>(initialTab)
  const [invoices,setInvoices]=usePersistentState<Invoice[]>('invoices',[])
  // Khuyến mãi chỉ thay đổi qua /api/promotions (server giữ số lượt đã dùng)
  const promotions=useCollection<Promotion[]>('promotions',[])
  async function promotionAction(path:string,options:{method?:string;body?:unknown},fallback:string){
    try{const res=await api<{message:string}>(path,options);await reload('promotions');notify(res.message)}
    catch(reason){notify(errorMessage(reason,fallback))}
  }
  // Phiếu trả hàng chỉ thay đổi qua API /api/returns (server tính tiền hoàn, nhập lại lô, trừ điểm)
  const returns=useCollection<ReturnRecord[]>('returns',[])
  const [query,setQuery]=useState('')
  const [status,setStatus]=useState('Tất cả trạng thái')
  const [employee,setEmployee]=useState('Tất cả nhân viên')
  const [customer,setCustomer]=useState('')
  // Để trống = không giới hạn ngày (dữ liệu mẫu có hóa đơn từ năm trước)
  const [fromDate,setFromDate]=useState('')
  const [toDate,setToDate]=useState('')
  const [dialog,setDialog]=useState<'invoice-detail'|'cancel-invoice'|'promotion-form'|'promotion-detail'|'delete-promotion'|'return-form'|'return-detail'|'approve-return'|'reject-return'|'email-invoice'|null>(null)
  const [selectedInvoice,setSelectedInvoice]=useState<Invoice|null>(null)
  const [selectedPromotion,setSelectedPromotion]=useState<Promotion|null>(null)
  const [selectedReturn,setSelectedReturn]=useState<ReturnRecord|null>(null)
  const [editing,setEditing]=useState(false)
  const [toast,setToast]=useState('')
  const notify=(text:string)=>{setToast(text);window.setTimeout(()=>setToast(''),3000)}
  const [orderBusy,setOrderBusy]=useState(false)
  const partnerCustomers=useCollection<Array<{phone:string;email?:string}>>('partners-customer',[])
  const customerEmailOf=(phone:string)=>partnerCustomers.find(c=>c.phone.replace(/D/g,'')===phone.replace(/D/g,'')&&phone.replace(/D/g,''))?.email||''
  /** Xử lý đơn online qua API: duyệt đơn thuốc, giao hàng, hoàn tất, xác nhận thanh toán (server kiểm tra quyền và trạng thái). */
  async function handleOrderAction(orderId:string,action:OrderAction){
    setOrderBusy(true)
    try{const res=await api<{message:string}>(`/orders/${encodeURIComponent(orderId)}/status`,{body:{action}});await reload('orders','notices');notify(res.message)}
    catch(reason){notify(errorMessage(reason))}
    finally{setOrderBusy(false)}
  }
  const sharedInvoices=useMemo<Invoice[]>(()=>commerce.orders.map(order=>{
    const parts=order.createdAt.includes(',')?order.createdAt.split(','):order.createdAt.split(' ')
    const time=parts.length>1?(parts[0].includes(':')?parts[0]:parts[1]).trim():''
    const date=parts.length>1?(parts[0].includes('/')?parts[0]:parts[1]).trim():order.createdAt
    const isPos=order.note.includes('POS')||order.address.includes('trực tiếp')
    // Nhân viên lấy từ đơn; đơn POS cũ chưa lưu nhân viên thì lấy người thanh toán trong lịch sử đơn
    const employee=order.employee||(isPos?order.timeline.find(step=>step.label.includes('quầy'))?.actor||'Nhân viên quầy':'Đơn trực tuyến')
    return{id:order.invoiceId,date:date||order.createdAt,time:time||'—',customer:order.customerName,phone:order.phone,employee,payment:order.paymentMethod,status:order.paymentStatus,items:order.items.map(item=>({id:item.productId,name:item.name,unit:item.unit,quantity:item.quantity,price:item.unitPrice,discount:item.discount,returned:0})),order}
  }),[commerce.orders])
  const allInvoices=useMemo(()=>[...sharedInvoices,...invoices.filter(invoice=>!sharedInvoices.some(shared=>shared.id===invoice.id))].map(invoice=>({...invoice,items:invoice.items.map(item=>({...item,returned:Math.max(item.returned,returnedQuantity(returns,invoice.id,item))}))})),[sharedInvoices,invoices,returns])
  const filteredInvoices=useMemo(()=>allInvoices.filter(i=>{
    const day=vnToISO(i.date)
    return (i.id.toLowerCase().includes(query.toLowerCase())||i.customer.toLowerCase().includes(query.toLowerCase()))&&(status==='Tất cả trạng thái'||i.status===status)&&(employee==='Tất cả nhân viên'||i.employee===employee)&&i.customer.toLowerCase().includes(customer.toLowerCase())
      &&(!fromDate||(!!day&&day>=fromDate))&&(!toDate||(!!day&&day<=toDate))
  }),[allInvoices,query,status,employee,customer,fromDate,toDate])
  // Danh sách nhân viên trong bộ lọc lấy từ chính các hóa đơn
  const employeeOptions=useMemo(()=>Array.from(new Set(allInvoices.map(i=>i.employee).filter(Boolean))).sort(),[allInvoices])
  // Trạng thái khuyến mãi tính theo ngày hiện tại và số lượt đã dùng
  const promotionsView=useMemo(()=>promotions.map(p=>({...p,status:effectiveStatus(p)})),[promotions])
  // Số liệu tổng quan tính từ dữ liệu thật (theo bộ lọc hiện tại)
  const updatedAt=`${nowTimeVN()}, ${todayVN()}`
  const invoiceCards=useMemo<SummaryCard[]>(()=>{
    const paid=filteredInvoices.filter(i=>RETURNABLE_STATUSES.includes(i.status))
    const refunded=returns.filter(r=>r.status==='Đã duyệt'&&paid.some(i=>i.id===r.invoiceId)).reduce((sum,r)=>sum+r.refund,0)
    const revenue=paid.reduce((sum,i)=>sum+invoiceTotal(i),0)-refunded
    const unpaid=filteredInvoices.filter(i=>['Chưa thanh toán','Chờ xác nhận'].includes(i.status)).length
    const closed=filteredInvoices.filter(i=>i.status.includes('hủy')||i.status==='Đã hoàn tiền').length
    const caption=fromDate||toDate?`Từ ${fromDate?todayVN(new Date(fromDate)):'…'} đến ${toDate?todayVN(new Date(toDate)):'…'}`:'Tất cả thời gian'
    return [['Doanh thu thực thu',money(revenue),'activity','green',caption],['Đã thanh toán',`${paid.length} hóa đơn`,'check','blue',caption],['Chưa thanh toán',`${unpaid} hóa đơn`,'invoice','amber',caption],['Đã hủy / hoàn tiền',`${closed} hóa đơn`,'close','red',caption]]
  },[filteredInvoices,returns,fromDate,toDate])
  const promotionCards=useMemo<SummaryCard[]>(()=>[
    ['Đang hoạt động',`${promotionsView.filter(p=>p.status==='Đang hoạt động').length} chương trình`,'percent','green',`Cập nhật ${updatedAt}`],
    ['Tổng lượt sử dụng',`${promotionsView.reduce((sum,p)=>sum+p.used,0).toLocaleString('vi-VN')} lượt`,'customers','blue',`Trên ${promotionsView.length} chương trình`],
    ['Đã kết thúc / tạm dừng',`${promotionsView.filter(p=>p.status!=='Đang hoạt động').length} chương trình`,'activity','purple',`Cập nhật ${updatedAt}`],
  ],[promotionsView,updatedAt])
  const returnCards=useMemo<SummaryCard[]>(()=>[
    ['Yêu cầu chờ duyệt',`${returns.filter(r=>r.status==='Chờ duyệt').length} phiếu`,'clipboard','amber',`Cập nhật ${updatedAt}`],
    ['Đã duyệt hoàn tiền',`${returns.filter(r=>r.status==='Đã duyệt').length} phiếu`,'activity','green',`Cập nhật ${updatedAt}`],
    ['Tổng giá trị đã hoàn',money(returns.filter(r=>r.status==='Đã duyệt').reduce((sum,r)=>sum+r.refund,0)),'invoice','blue',`Cập nhật ${updatedAt}`],
  ],[returns,updatedAt])
  const filteredPromotions=promotionsView.filter(p=>(p.code.toLowerCase().includes(query.toLowerCase())||p.name.toLowerCase().includes(query.toLowerCase()))&&(status==='Tất cả trạng thái'||p.status===status))
  const filteredReturns=returns.filter(r=>(r.id.toLowerCase().includes(query.toLowerCase())||r.invoiceId.toLowerCase().includes(query.toLowerCase())||r.customer.toLowerCase().includes(query.toLowerCase()))&&(status==='Tất cả trạng thái'||r.status===status))
  useEffect(()=>{
    if(!initialRecord)return
    if(tab==='invoices'){
      const invoice=allInvoices.find(item=>item.id.toLowerCase()===initialRecord.toLowerCase()||item.order?.id.toLowerCase()===initialRecord.toLowerCase())
      if(invoice){setSelectedInvoice(invoice);setDialog('invoice-detail')}
      else setQuery(initialRecord)
    }else if(tab==='promotions'){
      const promotion=promotionsView.find(item=>item.code.toLowerCase()===initialRecord.toLowerCase())
      if(promotion){setSelectedPromotion(promotion);setDialog('promotion-detail')}
    }
  },[initialRecord,tab,allInvoices,promotionsView])
  const [promotionError,setPromotionError]=useState('')
  const promotionCategories=useCollection<Array<{name:string}>>('categories',[])
  const [promotionSaving,setPromotionSaving]=useState(false)
  /** Lưu khuyến mãi qua /api/promotions/save: chỉ đóng form và báo thành công khi server đã nhận; lỗi thì giữ form để sửa. */
  async function savePromotion(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setPromotionError('')
    if(promotionSaving)return
    const d=new FormData(e.currentTarget),get=(k:string)=>String(d.get(k)||'').trim(),num=(k:string)=>Number(get(k)||0)
    const type=get('type'),value=num('value'),code=get('code').toUpperCase(),applies=get('applies'),productIds=d.getAll('productIds').map(String)
    const maximum=type==='Theo phần trăm'?num('maximum'):value
    const error=!/^[A-Z0-9_-]{3,20}$/.test(code)?'Mã khuyến mãi gồm 3–20 chữ in hoa, số, dấu - hoặc _.'
      :(!editing||selectedPromotion?.code!==code)&&promotions.some(p=>p.code.toUpperCase()===code)?`Mã ${code} đã tồn tại.`
      :!get('name')?'Vui lòng nhập tên chương trình.'
      :editing&&selectedPromotion&&selectedPromotion.used>0&&selectedPromotion.code!==code?`Mã ${selectedPromotion.code} đã có ${selectedPromotion.used} lượt dùng nên không đổi mã được.`
      :dateError(get('start'),'Ngày bắt đầu')||dateError(get('end'),'Ngày kết thúc')?dateError(get('start'),'Ngày bắt đầu')||dateError(get('end'),'Ngày kết thúc')
      :vnToISO(get('end'))<vnToISO(get('start'))?'Ngày kết thúc phải sau ngày bắt đầu.'
      :!(value>0)?'Giá trị giảm phải lớn hơn 0.'
      :type==='Theo phần trăm'&&value>100?'Giảm theo phần trăm không được vượt quá 100%.'
      :num('minimum')<0||maximum<0?'Giá trị tối thiểu / tối đa không được âm.'
      :type==='Số tiền cố định'&&num('minimum')<value?`Giảm cố định ${money(value)} cần giá trị đơn tối thiểu từ ${money(value)} trở lên.`
      :num('limit')<0||num('perCustomer')<0?'Số lượt không được âm.'
      :editing&&selectedPromotion&&num('limit')>0&&num('limit')<selectedPromotion.used?`Giới hạn lượt không được nhỏ hơn số lượt đã dùng (${selectedPromotion.used}).`
      :applies===APPLIES_PRODUCTS&&!productIds.length?'Hãy chọn ít nhất một thuốc được áp dụng.'
      :''
    if(error){setPromotionError(error);return}
    // Lưu trạng thái người dùng chọn (Đang hoạt động/Tạm dừng); "Đã kết thúc" được tính tự động theo ngày và số lượt
    // Số lượt đã dùng do server đếm, không gửi lên
    const item={code,name:get('name'),start:get('start'),end:get('end'),type,value,minimum:num('minimum'),maximum,applies,productIds:applies===APPLIES_PRODUCTS?productIds:undefined,limit:num('limit'),perCustomer:num('perCustomer'),status:get('status')||'Đang hoạt động'}
    setPromotionSaving(true)
    try{
      const res=await api<{message:string}>('/promotions/save',{body:{originalCode:editing&&selectedPromotion?selectedPromotion.code:null,promotion:item}})
      await reload('promotions');setDialog(null);notify(res.message)
    }catch(reason){setPromotionError(errorMessage(reason,'Không lưu được chương trình khuyến mãi.'))}
    finally{setPromotionSaving(false)}
  }
  /** Tạo phiếu trả hàng qua server: server kiểm tra số lượng còn trả được và tính tiền hoàn (đã chia phần giảm của mã khuyến mãi). */
  async function saveReturn(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const d=new FormData(e.currentTarget),invoice=allInvoices.find(i=>i.id===String(d.get('invoice'))),item=invoice?.items.find(x=>x.id===String(d.get('medicine'))),qty=Number(d.get('quantity'))
    if(!invoice||!item)return
    if(!Number.isInteger(qty)||qty<1){notify('Số lượng trả phải là số nguyên lớn hơn 0');return}
    const remaining=item.quantity-item.returned
    if(qty>remaining){notify(remaining>0?`Chỉ có thể trả tối đa ${remaining} ${item.unit}`:`${item.name} đã được trả hết hoặc đang chờ duyệt trả`);return}
    try{const res=await api<{message:string}>('/returns',{body:{invoiceId:invoice.id,productId:item.id,quantity:qty,reason:String(d.get('reason')||'')}});await reload('returns');setDialog(null);notify(res.message)}
    catch(reason){notify(errorMessage(reason,'Không tạo được phiếu trả hàng.'))}
  }
  async function cancelInvoice(){
    if(!selectedInvoice)return
    if(selectedInvoice.order){const response=await commerce.cancelOrder(selectedInvoice.order.id,'Nhân viên quản lý hủy hóa đơn');setDialog(null);notify(response.ok?'Đã hủy hóa đơn và hoàn lại tồn kho của đơn':response.message);return}
    setInvoices(invoices.map(i=>i.id===selectedInvoice.id?{...i,status:'Đã hủy'}:i));setDialog(null);notify('Đã hủy hóa đơn, doanh thu không còn được ghi nhận')
  }
  /** Duyệt trả hàng trên server: nhập lại đúng lô đã bán, đồng bộ tồn, trừ điểm thành viên, cập nhật trạng thái hóa đơn. */
  async function approveReturn(){
    if(!selectedReturn||selectedReturn.status!=='Chờ duyệt')return
    try{const res=await api<{message:string}>(`/returns/${encodeURIComponent(selectedReturn.id)}/approve`,{body:{}});await reload('returns','orders','invoices','products','inventory-stock','pos-customers','notices');setDialog(null);notify(res.message)}
    catch(reason){setDialog(null);notify(errorMessage(reason,'Không duyệt được phiếu trả hàng.'))}
  }
  async function rejectReturn(){
    if(!selectedReturn)return
    try{const res=await api<{message:string}>(`/returns/${encodeURIComponent(selectedReturn.id)}/reject`,{body:{}});await reload('returns');setDialog(null);notify(res.message)}
    catch(reason){setDialog(null);notify(errorMessage(reason,'Không từ chối được phiếu trả hàng.'))}
  }
  return <div className="billing-module">
    <div className="inventory-tabs billing-tabs"><button className={tab==='invoices'?'active':''} onClick={()=>{setTab('invoices');setQuery('');setStatus('Tất cả trạng thái')}}><Icon name="invoice"/>Hóa đơn</button><button className={tab==='promotions'?'active':''} onClick={()=>{setTab('promotions');setQuery('');setStatus('Tất cả trạng thái')}}><Icon name="percent"/>Khuyến mãi</button><button className={tab==='returns'?'active':''} onClick={()=>{setTab('returns');setQuery('');setStatus('Tất cả trạng thái')}}><Icon name="archive"/>Trả hàng</button></div>
    {tab==='invoices'&&<InvoiceList cards={invoiceCards} employees={employeeOptions} totalCount={allInvoices.length} invoices={filteredInvoices} query={query} setQuery={setQuery} status={status} setStatus={setStatus} employee={employee} setEmployee={setEmployee} customer={customer} setCustomer={setCustomer} fromDate={fromDate} setFromDate={setFromDate} toDate={toDate} setToDate={setToDate} onDetail={i=>{setSelectedInvoice(i);setDialog('invoice-detail')}} onExport={()=>{const rows=filteredInvoices.map(i=>({id:i.id,date:i.date,time:i.time,customer:i.customer,phone:i.phone,employee:i.employee,payment:i.payment,total:invoiceTotal(i).toLocaleString('vi-VN')+' VNĐ',status:i.status} as Record<string,unknown>));exportToExcel(INVOICE_COLUMNS,rows,'hoa-don');notify('Đang tải file Excel hóa đơn...')}}/>}
    {tab==='promotions'&&<PromotionList cards={promotionCards} promotions={filteredPromotions} query={query} setQuery={setQuery} status={status} setStatus={setStatus} onCreate={()=>{setEditing(false);setSelectedPromotion(null);setDialog('promotion-form')}} onDetail={p=>{setSelectedPromotion(p);setDialog('promotion-detail')}} onEdit={p=>{setEditing(true);setSelectedPromotion(p);setDialog('promotion-form')}} onDelete={p=>{setSelectedPromotion(p);setDialog('delete-promotion')}} onToggle={p=>{const stored=promotions.find(x=>x.code===p.code)?.status;void promotionAction(`/promotions/${encodeURIComponent(p.code)}/status`,{body:{status:stored==='Tạm dừng'?'Đang hoạt động':'Tạm dừng'}},'Không đổi được trạng thái khuyến mãi.')}}/>}
    {tab==='returns'&&<ReturnList cards={returnCards} returns={filteredReturns} query={query} setQuery={setQuery} status={status} setStatus={setStatus} onCreate={()=>setDialog('return-form')} onDetail={r=>{setSelectedReturn(r);setDialog('return-detail')}}/>}
    {dialog==='invoice-detail'&&selectedInvoice&&<InvoiceDetail invoice={allInvoices.find(i=>i.id===selectedInvoice.id)||selectedInvoice} busy={orderBusy} onAction={handleOrderAction} products={commerce.products} onClose={()=>setDialog(null)} onCancel={()=>setDialog('cancel-invoice')} onEmail={()=>setDialog('email-invoice')}/>}
    {dialog==='email-invoice'&&selectedInvoice&&<EmailSender invoiceId={selectedInvoice.id} customerName={selectedInvoice.customer} customerEmail={customerEmailOf(selectedInvoice.phone)} html={buildInvoiceHtml({id:selectedInvoice.id,date:selectedInvoice.date,time:selectedInvoice.time,customer:selectedInvoice.customer,phone:selectedInvoice.phone,employee:selectedInvoice.employee,payment:selectedInvoice.payment,status:selectedInvoice.status,items:selectedInvoice.items})} summary={invoiceSummary(selectedInvoice)} onClose={()=>setDialog('invoice-detail')} onSent={()=>notify('Hóa đơn đã được gửi qua email!')}/>}
    {dialog==='cancel-invoice'&&selectedInvoice&&<ConfirmDanger title="Hủy hóa đơn?" text={selectedInvoice.order?`Đơn ${selectedInvoice.order.id} chưa hoàn tất sẽ bị hủy, hóa đơn ${selectedInvoice.id} không được tính vào doanh thu và số lượng thuốc của đơn được hoàn lại tồn kho.`:`Hóa đơn ${selectedInvoice.id} sẽ không được tính vào doanh thu. Tồn kho không thay đổi.`} action="Xác nhận hủy" onClose={()=>setDialog('invoice-detail')} onConfirm={cancelInvoice}/>}
    {dialog==='promotion-form'&&<PromotionForm promotion={selectedPromotion} editing={editing} error={promotionError} categories={[...new Set([...promotionCategories.map(c=>c.name),...commerce.products.map(p=>p.category)].filter(Boolean))]} products={commerce.products.filter(p=>!p.discontinued)} onClose={()=>{setDialog(null);setPromotionError('')}} onSubmit={savePromotion}/>}
    {dialog==='promotion-detail'&&selectedPromotion&&<PromotionDetail promotion={selectedPromotion} onClose={()=>setDialog(null)} onEdit={()=>{setEditing(true);setDialog('promotion-form')}}/>}
    {dialog==='delete-promotion'&&selectedPromotion&&<ConfirmDanger title="Xóa khuyến mãi?" text={`Mã ${selectedPromotion.code} sẽ bị xóa. Các hóa đơn đã áp dụng mã này không bị thay đổi.`} action="Xóa khuyến mãi" onClose={()=>setDialog(null)} onConfirm={()=>{setDialog(null);void promotionAction(`/promotions/${encodeURIComponent(selectedPromotion.code)}`,{method:'DELETE'},'Không xóa được chương trình khuyến mãi.')}}/>}
    {dialog==='return-form'&&<ReturnForm invoices={allInvoices} onClose={()=>setDialog(null)} onSubmit={saveReturn}/>}
    {dialog==='return-detail'&&selectedReturn&&<ReturnDetail record={selectedReturn} onClose={()=>setDialog(null)} onApprove={()=>setDialog('approve-return')} onReject={()=>setDialog('reject-return')}/>}
    {dialog==='approve-return'&&selectedReturn&&<div className="dialog-layer"><section className="confirm-dialog"><span className="confirm-icon green"><Icon name="check"/></span><h2>Duyệt trả hàng?</h2><p>Khách hàng sẽ được hoàn <strong>{money(selectedReturn.refund)}</strong>. Sản phẩm đủ điều kiện sẽ được nhập lại kho bán hàng.</p><div><Button variant="secondary" onClick={()=>setDialog('return-detail')}>Quay lại</Button><Button onClick={approveReturn}>Duyệt & hoàn tiền</Button></div></section></div>}
    {dialog==='reject-return'&&selectedReturn&&<ConfirmDanger title="Từ chối trả hàng?" text="Yêu cầu sẽ được đánh dấu từ chối. Tồn kho và trạng thái hóa đơn không thay đổi." action="Xác nhận từ chối" onClose={()=>setDialog('return-detail')} onConfirm={rejectReturn}/>}
    {toast&&<div className="toast"><span><Icon name="check"/></span><div><strong>{toast}</strong><small>Dữ liệu đã được lưu lên máy chủ.</small></div><button onClick={()=>setToast('')}><Icon name="close"/></button></div>}
  </div>
}

function InvoiceList({cards,employees,totalCount,invoices,query,setQuery,status,setStatus,employee,setEmployee,customer,setCustomer,fromDate,setFromDate,toDate,setToDate,onDetail,onExport}:{cards:SummaryCard[];employees:string[];totalCount:number;invoices:Invoice[];query:string;setQuery:(x:string)=>void;status:string;setStatus:(x:string)=>void;employee:string;setEmployee:(x:string)=>void;customer:string;setCustomer:(x:string)=>void;fromDate:string;setFromDate:(x:string)=>void;toDate:string;setToDate:(x:string)=>void;onDetail:(x:Invoice)=>void;onExport:()=>void}){
  const pg=usePagination(invoices,`${query}|${status}|${employee}|${customer}|${fromDate}|${toDate}`)
  return <><SummaryCards className="billing-summary" cards={cards}/><section className="card billing-list-card"><div className="operation-heading"><div><h2>Danh sách hóa đơn</h2><p>Theo dõi giao dịch bán hàng và trạng thái thanh toán.</p></div><Button variant="secondary" icon="download" onClick={onExport}>Xuất hóa đơn</Button></div><div className="invoice-filter-panel"><div className="table-search"><Icon name="search" size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Tìm mã hóa đơn hoặc khách hàng..."/></div><label><span>Từ ngày</span><input type="date" value={fromDate} onChange={e=>setFromDate(e.target.value)}/></label><label><span>Đến ngày</span><input type="date" value={toDate} onChange={e=>setToDate(e.target.value)}/></label><select value={employee} onChange={e=>setEmployee(e.target.value)}><option>Tất cả nhân viên</option>{employees.map(name=><option key={name}>{name}</option>)}</select><input className="customer-filter" value={customer} onChange={e=>setCustomer(e.target.value)} placeholder="Lọc theo khách hàng"/><select value={status} onChange={e=>setStatus(e.target.value)}><option>Tất cả trạng thái</option><option>Bản nháp</option><option>Đã thanh toán</option><option>Chưa thanh toán</option><option>Đã hủy</option><option>Hoàn tiền một phần</option><option>Đã hoàn tiền</option></select></div><div className="table-wrap"><table className="invoice-list-table"><thead><tr><th>STT</th><th>MÃ HÓA ĐƠN</th><th>NGÀY GIỜ</th><th>KHÁCH HÀNG</th><th>NHÂN VIÊN</th><th>SẢN PHẨM</th><th>TỔNG TIỀN</th><th>THANH TOÁN</th><th>TRẠNG THÁI</th><th /></tr></thead><tbody>{pg.items.map((i,n)=><tr key={i.id} onDoubleClick={()=>onDetail(i)}><td className="stt-cell">{pg.start+n+1}</td><td><button className="operation-id" onClick={()=>onDetail(i)}>{i.id}</button></td><td><strong>{i.date}</strong><small>{i.time}</small></td><td><strong>{i.customer}</strong><small>{i.phone}</small></td><td>{i.employee}</td><td>{i.items.reduce((a,b)=>a+b.quantity,0)} sản phẩm</td><td><strong>{money(invoiceTotal(i))}</strong></td><td>{i.payment}</td><td><Badge kind={statusKind(i.status)}>{i.status}</Badge></td><td><button className="mini-action" onClick={()=>onDetail(i)}>Chi tiết <Icon name="chevron"/></button></td></tr>)}</tbody></table></div><Pagination page={pg.page} totalPages={pg.totalPages} total={invoices.length} shown={pg.items.length} noun={invoices.length===totalCount?'hóa đơn':`hóa đơn (lọc từ ${totalCount})`} onPage={pg.setPage}/></section></>
}

/** Tóm tắt hóa đơn dạng văn bản (dùng khi gửi bằng ứng dụng email trên máy). */
function invoiceSummary(invoice:Invoice){
  const lines=invoice.items.map(i=>`- ${i.name} x${i.quantity}: ${money(i.price*i.quantity*(1-i.discount/100))}`)
  return [`Hóa đơn ${invoice.id} — ${invoice.date} ${invoice.time}`,`Khách hàng: ${invoice.customer}`,...lines,`Tổng thanh toán: ${money(invoiceTotal(invoice))}`,'','Nhà thuốc PHARMASOFT'].join('\n')
}

type OrderAction='approve-prescription'|'ship'|'complete'|'confirm-payment'|'confirm-refund'
const ORDER_STEPS=['Chờ dược sĩ kiểm tra đơn','Đã tiếp nhận','Đang giao hàng','Hoàn tất']
/** Quy trình xử lý đơn online: hiển thị tiến trình và các nút phù hợp với trạng thái + vai trò. */
function OrderWorkflow({order,busy,onAction}:{order:DemoOrder;busy:boolean;onAction:(id:string,action:OrderAction)=>void}){
  const role=currentSession()?.role||''
  const can=(roles:string[])=>roles.includes(role)
  const status=order.orderStatus
  const current=ORDER_STEPS.indexOf(status)
  const steps=ORDER_STEPS.filter((s,i)=>i>0||status===s||order.timeline.some(t=>t.label.includes('dược sĩ')))
  const actions:{action:OrderAction;label:string;show:boolean}[]=[
    {action:'approve-prescription',label:'Duyệt đơn thuốc',show:status==='Chờ dược sĩ kiểm tra đơn'&&can(['admin','pharmacist'])},
    {action:'ship',label:'Bàn giao vận chuyển',show:status==='Đã tiếp nhận'&&(order.paymentMethod!=='Chuyển khoản'||order.paymentStatus==='Đã thanh toán')&&can(['admin','pharmacist'])},
    {action:'complete',label:'Xác nhận đã giao',show:status==='Đang giao hàng'&&can(['admin','pharmacist'])},
    {action:'confirm-payment',label:'Xác nhận đã nhận tiền',show:status!=='Đã hủy'&&order.paymentStatus!=='Đã thanh toán'&&order.paymentMethod!=='COD'&&can(['admin','pharmacist'])},
    {action:'confirm-refund',label:'Xác nhận đã hoàn tiền',show:order.paymentStatus==='Chờ hoàn tiền'&&can(['admin','pharmacist'])},
  ]
  const visible=actions.filter(a=>a.show)
  return <div className="order-workflow"><div className="order-workflow__head"><div><small>XỬ LÝ ĐƠN ONLINE</small><strong>{status}</strong><span>{order.paymentMethod} • {order.paymentStatus}</span></div><div className="order-workflow__actions">{visible.length===0?<span className="muted">{status==='Đã hủy'?'Đơn đã hủy':status==='Hoàn tất'?'Đơn đã hoàn tất':status==='Chờ dược sĩ kiểm tra đơn'?'Chờ dược sĩ duyệt đơn thuốc':'Không có thao tác cho vai trò của bạn'}</span>:visible.map(a=><Button key={a.action} disabled={busy} onClick={()=>onAction(order.id,a.action)}>{busy?'Đang xử lý...':a.label}</Button>)}</div></div>{status!=='Đã hủy'&&<ol className="order-workflow__steps">{steps.map(step=>{const i=ORDER_STEPS.indexOf(step);return <li key={step} className={i<current?'done':i===current?'current':''}><span>{i<current?'✓':''}</span>{step}</li>})}</ol>}<ul className="order-workflow__timeline">{[...order.timeline].reverse().slice(0,4).map((t,i)=><li key={i}><strong>{t.label}</strong><small>{t.actor} • {t.time}</small></li>)}</ul></div>
}

function InvoiceDetail({invoice,products,busy,onAction,onClose,onCancel,onEmail}:{invoice:Invoice;products:DemoProduct[];busy:boolean;onAction:(id:string,action:OrderAction)=>void;onClose:()=>void;onCancel:()=>void;onEmail?:()=>void}){
  const order=invoice.order
  // Đơn đã hoàn tất (bán tại quầy, đã giao) không được hủy, chỉ được trả hàng
  const cancelable=order?canCancelOrder(order):!['Đã hủy','Đã hoàn tiền','Hoàn tiền một phần'].includes(invoice.status)
  const cancelHint=cancelable?'':order&&order.orderStatus==='Hoàn tất'?'Đơn đã hoàn tất — hãy dùng chức năng Trả hàng':'Hóa đơn đã hủy hoặc đã hoàn tiền'
  const total=invoiceTotal(invoice)
  const subtotal=order?order.subtotal:invoice.items.reduce((a,b)=>a+b.price*b.quantity,0)
  const discount=order?order.discount:invoice.items.reduce((a,b)=>a+b.price*b.quantity*b.discount/100,0)
  const invoiceItems=invoice.items.map(item=>({...item,product:products.find(product=>product.id===item.id)}))
  function handlePrint(){
    // Hóa đơn của đơn hàng: in đủ khuyến mãi và phí giao để khớp số tiền thực thu
    if(order){printOrderInvoice({...order,items:order.items.map(item=>({...item,image:products.find(product=>product.id===item.productId)?.image}))});return}
    const html=buildInvoiceHtml({id:invoice.id,date:invoice.date,time:invoice.time,customer:invoice.customer,phone:invoice.phone,employee:invoice.employee,payment:invoice.payment,status:invoice.status,items:invoiceItems.map(({product,...item})=>({...item,image:product?.image}))})
    printHtmlDirect(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Hóa đơn ${invoice.id}</title><style>@page{size:A4 portrait;margin:15mm}body{font-family:'Be Vietnam Pro',Arial,sans-serif;color:#18241e;margin:0;padding:0;background:white}</style></head><body>${html}</body></html>`)
  }
  return <div className="dialog-layer"><section className="dialog invoice-management-detail print-invoice-managed"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT HÓA ĐƠN</div><h2>{invoice.id}</h2><p>{invoice.date} • {invoice.time} • {invoice.employee}</p></div><Badge kind={statusKind(invoice.status)}>{invoice.status}</Badge><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div><div className="managed-invoice-parties"><div><span><Icon name="customers"/></span><div><small>KHÁCH HÀNG</small><strong>{invoice.customer}</strong><p>{invoice.phone}</p></div></div><div><span><Icon name="invoice"/></span><div><small>THANH TOÁN</small><strong>{invoice.payment}</strong><p>Trạng thái: {invoice.status}</p></div></div></div><div className="managed-invoice-items"><table><thead><tr><th>SẢN PHẨM</th><th>ĐƠN VỊ</th><th>ĐƠN GIÁ</th><th>SỐ LƯỢNG</th><th>GIẢM GIÁ</th><th>ĐÃ TRẢ</th><th>THÀNH TIỀN</th></tr></thead><tbody>{invoiceItems.map(({product,...item})=><tr key={item.id}><td className="invoice-product-cell"><ProductImage className="invoice-product-image" name={item.name} image={product?.image} strength={product?.strength} color={product?.color}/><span><strong>{item.name}</strong><small>{item.id}</small></span></td><td>{item.unit}</td><td>{money(item.price)}</td><td>{item.quantity}</td><td>{item.discount}%</td><td>{item.returned}</td><td><strong>{money(item.price*item.quantity*(1-item.discount/100))}</strong></td></tr>)}</tbody></table></div><div className="managed-invoice-total"><div><span>Tạm tính</span><strong>{money(subtotal)}</strong></div><div><span>Giảm giá{order?.promotionCode?` (gồm mã ${order.promotionCode})`:''}</span><strong>− {money(discount)}</strong></div>{order&&order.shippingFee>0&&<div><span>Phí giao hàng</span><strong>{money(order.shippingFee)}</strong></div>}{order&&order.surcharge>0&&<div><span>Phụ phí</span><strong>{money(order.surcharge)}</strong></div>}<div><span>TỔNG THANH TOÁN</span><strong>{money(total)}</strong></div></div>{order&&!order.employee&&<OrderWorkflow order={order} busy={busy} onAction={onAction}/>}<div className="dialog__footer inventory-detail-actions"><button className="simulate-fail" disabled={!cancelable} title={cancelHint} onClick={onCancel}>Hủy hóa đơn</button>{onEmail&&<Button variant="secondary" icon="bell" onClick={onEmail}>Gửi email</Button>}<Button variant="secondary" icon="download" onClick={handlePrint}>In hóa đơn</Button><Button icon="file" onClick={()=>handlePrint()}>Xuất PDF</Button></div></section></div>
}

function PromotionList({cards,promotions,query,setQuery,status,setStatus,onCreate,onDetail,onEdit,onDelete,onToggle}:{cards:SummaryCard[];promotions:Promotion[];query:string;setQuery:(x:string)=>void;status:string;setStatus:(x:string)=>void;onCreate:()=>void;onDetail:(x:Promotion)=>void;onEdit:(x:Promotion)=>void;onDelete:(x:Promotion)=>void;onToggle:(x:Promotion)=>void}){
  return <><SummaryCards className="promotion-summary" cards={cards}/><section className="card promotions-card"><div className="operation-heading"><div><h2>Chương trình khuyến mãi</h2><p>Thiết lập ưu đãi và giới hạn áp dụng tại điểm bán.</p></div><Button icon="plus" onClick={onCreate}>Thêm khuyến mãi</Button></div><div className="partner-toolbar"><div className="table-search partner-search"><Icon name="search" size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Tìm mã hoặc tên khuyến mãi..."/></div><select value={status} onChange={e=>setStatus(e.target.value)}><option>Tất cả trạng thái</option><option>Đang hoạt động</option><option>Tạm dừng</option><option>Đã kết thúc</option></select></div><div className="promotion-grid">{promotions.map(p=><article className={`promotion-card ${p.status==='Tạm dừng'?'paused':p.status==='Đã kết thúc'?'ended':''}`} key={p.code}><div className="promotion-card-top"><span className="promo-icon"><Icon name="percent"/></span><Badge kind={p.status==='Đang hoạt động'?'ok':p.status==='Đã kết thúc'?'danger':'warning'}>{p.status}</Badge></div><button className="promo-main" onClick={()=>onDetail(p)}><span>{p.code}</span><strong>{p.name}</strong><small>{p.start} – {p.end}</small><div className="promo-value">{p.type==='Theo phần trăm'?`${p.value}%`:money(p.value)}<em>{p.type}</em></div></button><div className="promo-usage"><span><i style={{width:`${Math.min(100,p.used/p.limit*100)}%`}}/></span><small>Đã dùng {p.used}/{p.limit} lượt</small></div><div className="promotion-card-actions"><button onClick={()=>onToggle(p)}>{p.status==='Đang hoạt động'?'Tạm dừng':'Kích hoạt'}</button><span/><button onClick={()=>onEdit(p)}><Icon name="settings"/></button><button className="delete" onClick={()=>onDelete(p)}><Icon name="close"/></button></div></article>)}</div></section></>
}

/** Form tạo/sửa khuyến mãi: phạm vi lấy theo danh mục thật, chọn thuốc cụ thể, giới hạn lượt mỗi khách. */
function PromotionForm({promotion,editing,error,categories,products,onClose,onSubmit}:{promotion:Promotion|null;editing:boolean;error:string;categories:string[];products:DemoProduct[];onClose:()=>void;onSubmit:(e:FormEvent<HTMLFormElement>)=>void}){
  const [type,setType]=useState(promotion?.type||'Theo phần trăm')
  const [applies,setApplies]=useState(promotion?.applies||APPLIES_WHOLE)
  const [perCustomer,setPerCustomer]=useState(String(promotion?.perCustomer??0))
  const [selected,setSelected]=useState<string[]>(promotion?.productIds||[])
  const [productQuery,setProductQuery]=useState('')
  const scopeOptions=[APPLIES_WHOLE,APPLIES_NEW_CUSTOMER,APPLIES_PRODUCTS,...categories.map(c=>CATEGORY_PREFIX+c)]
  if(promotion?.applies&&!scopeOptions.includes(promotion.applies))scopeOptions.push(promotion.applies)
  const visibleProducts=products.filter(p=>(p.name+' '+p.id).toLowerCase().includes(productQuery.toLowerCase()))
  return <div className="dialog-layer"><section className="dialog promotion-form-dialog"><div className="dialog__header"><div><div className="eyebrow">{editing?'CHỈNH SỬA ƯU ĐÃI':'CHƯƠNG TRÌNH MỚI'}</div><h2>{editing?'Cập nhật khuyến mãi':'Thêm chương trình khuyến mãi'}</h2><p>Cấu hình điều kiện và giới hạn giảm giá.</p></div><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div>
  <form onSubmit={onSubmit}>{error&&<div className="auth-alert" role="alert"><Icon name="help"/><div><strong>Chưa lưu được</strong><span>{error}</span></div></div>}<div className="promotion-form-grid">
    <label className="field"><span>Mã khuyến mãi *</span><input name="code" defaultValue={promotion?.code} placeholder="Ví dụ: HEALTH10" style={{textTransform:'uppercase'}} readOnly={editing&&!!promotion&&promotion.used>0} title={editing&&promotion&&promotion.used>0?'Mã đã có lượt dùng nên không đổi được':undefined} required/>{editing&&promotion&&promotion.used>0&&<small className="muted">Đã có {promotion.used} lượt dùng, không đổi mã được</small>}</label>
    <label className="field"><span>Tên chương trình *</span><input name="name" defaultValue={promotion?.name} required/></label>
    <label className="field"><span>Ngày bắt đầu *</span><input name="start" defaultValue={promotion?.start} placeholder="DD/MM/YYYY" required/></label>
    <label className="field"><span>Ngày kết thúc *</span><input name="end" defaultValue={promotion?.end} placeholder="DD/MM/YYYY" required/></label>
    <label className="field"><span>Loại giảm giá</span><select name="type" value={type} onChange={e=>setType(e.target.value)}><option>Theo phần trăm</option><option>Số tiền cố định</option></select></label>
    <label className="field"><span>Giá trị giảm *</span><div className="field__suffix"><input name="value" type="number" min={1} max={type==='Theo phần trăm'?100:undefined} defaultValue={promotion?.value} required/><span>{type==='Theo phần trăm'?'%':'VNĐ'}</span></div></label>
    <label className="field"><span>Giá trị đơn tối thiểu</span><div className="field__suffix"><input name="minimum" type="number" min={0} defaultValue={promotion?.minimum||0}/><span>VNĐ</span></div></label>
    {type==='Theo phần trăm'?<label className="field"><span>Giảm tối đa (0 = không giới hạn)</span><div className="field__suffix"><input name="maximum" type="number" min={0} defaultValue={promotion?.maximum||0}/><span>VNĐ</span></div></label>:<div className="field"><span>Giảm tối đa</span><small className="muted">Bằng giá trị giảm cố định; đơn tối thiểu phải từ số tiền giảm trở lên</small></div>}
    <label className="field field--wide"><span>Phạm vi áp dụng</span><select name="applies" value={applies} onChange={e=>{setApplies(e.target.value);if(e.target.value===APPLIES_NEW_CUSTOMER&&Number(perCustomer)===0)setPerCustomer('1')}}>{scopeOptions.map(o=><option key={o}>{o}</option>)}</select></label>
    {applies===APPLIES_PRODUCTS&&<div className="field field--wide promotion-products"><span>Thuốc được áp dụng * <em>({selected.length} đã chọn)</em></span><div className="table-search"><Icon name="search" size={14}/><input value={productQuery} onChange={e=>setProductQuery(e.target.value)} placeholder="Tìm thuốc..."/></div><div className="promotion-products__list">{visibleProducts.map(p=><label key={p.id} className="check-field"><input type="checkbox" name="productIds" value={p.id} checked={selected.includes(p.id)} onChange={e=>setSelected(e.target.checked?[...selected,p.id]:selected.filter(x=>x!==p.id))}/><span>{p.name} <small className="muted">{p.id}</small></span></label>)}</div>{selected.filter(id=>!visibleProducts.some(p=>p.id===id)).map(id=><input key={id} type="hidden" name="productIds" value={id}/>)}</div>}
    <label className="field"><span>Giới hạn tổng lượt (0 = không giới hạn)</span><input name="limit" type="number" min={0} defaultValue={promotion?.limit??100}/></label>
    <label className="field"><span>Số lần mỗi khách (0 = không giới hạn)</span><input name="perCustomer" type="number" min={0} value={perCustomer} onChange={e=>setPerCustomer(e.target.value)}/></label>
    <label className="field"><span>Trạng thái</span><select name="status" defaultValue={promotion?.status==='Tạm dừng'?'Tạm dừng':'Đang hoạt động'}><option>Đang hoạt động</option><option>Tạm dừng</option></select></label>
  </div><div className="promotion-rule-note"><Icon name="shield"/><span>Máy chủ chỉ áp dụng mã trong thời gian hiệu lực, khi còn lượt, đủ giá trị đơn tối thiểu (tính sau giảm giá sản phẩm) và đúng phạm vi. Tiền giảm không vượt quá mức tối đa và giá trị hàng được áp dụng. Hủy đơn sẽ trả lại lượt dùng.</span></div><div className="dialog__footer"><Button variant="secondary" onClick={onClose}>Hủy bỏ</Button><Button type="submit">{editing?'Lưu thay đổi':'Tạo khuyến mãi'}</Button></div></form></section></div>
}

function PromotionDetail({promotion,onClose,onEdit}:{promotion:Promotion;onClose:()=>void;onEdit:()=>void}){return <div className="dialog-layer"><section className="dialog promotion-detail-dialog"><div className="promotion-detail-hero"><span><Icon name="percent" size={28}/></span><Badge kind={promotion.status==='Đang hoạt động'?'ok':'warning'}>{promotion.status}</Badge><h2>{promotion.name}</h2><strong>{promotion.code}</strong><p>{promotion.start} – {promotion.end}</p></div><button className="icon-button promotion-close" onClick={onClose}><Icon name="close"/></button><div className="promotion-detail-grid">{[['Hình thức',promotion.type],['Giá trị giảm',promotion.type==='Theo phần trăm'?`${promotion.value}%`:money(promotion.value)],['Đơn tối thiểu',money(promotion.minimum)],['Giảm tối đa',promotion.maximum>0?money(promotion.maximum):'Không giới hạn'],['Phạm vi',promotion.applies===APPLIES_PRODUCTS?`${promotion.applies}: ${(promotion.productIds||[]).join(', ')}`:promotion.applies],['Lượt sử dụng',promotion.limit>0?`${promotion.used}/${promotion.limit} lượt`:`${promotion.used} lượt (không giới hạn)`],['Mỗi khách',promotion.perCustomer?`Tối đa ${promotion.perCustomer} lần`:'Không giới hạn']].map(x=><div key={x[0]}><small>{x[0]}</small><strong>{x[1]}</strong></div>)}</div><div className="dialog__footer report-footer"><Button variant="secondary" onClick={onClose}>Đóng</Button><Button icon="settings" onClick={onEdit}>Chỉnh sửa</Button></div></section></div>}

function ReturnList({cards,returns,query,setQuery,status,setStatus,onCreate,onDetail}:{cards:SummaryCard[];returns:ReturnRecord[];query:string;setQuery:(x:string)=>void;status:string;setStatus:(x:string)=>void;onCreate:()=>void;onDetail:(x:ReturnRecord)=>void}){const pg=usePagination(returns,`${query}|${status}`);return <><SummaryCards className="return-summary" cards={cards}/><section className="card billing-list-card"><div className="operation-heading"><div><h2>Danh sách trả hàng</h2><p>Xử lý sản phẩm trả lại và hoàn tiền theo hóa đơn gốc.</p></div><Button icon="plus" onClick={onCreate}>Tạo phiếu trả hàng</Button></div><div className="partner-toolbar"><div className="table-search partner-search"><Icon name="search" size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Tìm mã phiếu, hóa đơn hoặc khách hàng..."/></div><select value={status} onChange={e=>setStatus(e.target.value)}><option>Tất cả trạng thái</option><option>Chờ duyệt</option><option>Đã duyệt</option><option>Đã từ chối</option></select></div><div className="table-wrap"><table><thead><tr><th>STT</th><th>MÃ PHIẾU</th><th>HÓA ĐƠN GỐC</th><th>NGÀY</th><th>KHÁCH HÀNG</th><th>SẢN PHẨM</th><th>SỐ LƯỢNG</th><th>HOÀN TIỀN</th><th>TRẠNG THÁI</th><th /></tr></thead><tbody>{pg.items.map((r,n)=><tr key={r.id}><td className="stt-cell">{pg.start+n+1}</td><td><button className="operation-id" onClick={()=>onDetail(r)}>{r.id}</button></td><td>{r.invoiceId}</td><td>{r.date}</td><td>{r.customer}</td><td>{r.medicine}</td><td>{r.quantity}</td><td><strong>{money(r.refund)}</strong></td><td><Badge kind={statusKind(r.status)}>{r.status}</Badge></td><td><button className="mini-action" onClick={()=>onDetail(r)}>Chi tiết <Icon name="chevron"/></button></td></tr>)}</tbody></table></div><Pagination page={pg.page} totalPages={pg.totalPages} total={returns.length} shown={pg.items.length} noun="phiếu trả" onPage={pg.setPage}/></section></>}

function ReturnForm({invoices,onClose,onSubmit}:{invoices:Invoice[];onClose:()=>void;onSubmit:(e:FormEvent<HTMLFormElement>)=>void}){const eligible=invoices.filter(i=>RETURNABLE_STATUSES.includes(i.status)&&(!i.order||i.order.orderStatus==='Hoàn tất')&&i.items.some(x=>x.quantity>x.returned));const [invoiceId,setInvoiceId]=useState(eligible[0]?.id||'');const invoice=eligible.find(i=>i.id===invoiceId);const [medicineId,setMedicineId]=useState(invoice?.items[0]?.id||'');const item=invoice?.items.find(i=>i.id===medicineId)||invoice?.items[0];return <div className="dialog-layer"><section className="dialog return-form-dialog"><div className="dialog__header"><div><div className="eyebrow">PHIẾU TRẢ HÀNG MỚI</div><h2>Tạo yêu cầu trả hàng</h2><p>Server tính tiền hoàn từ giá đã giảm trên hóa đơn gốc, đã trừ phần giảm của mã khuyến mãi. Chỉ trả được đơn đã hoàn tất.</p></div><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div><form onSubmit={onSubmit}><div className="return-form-body"><label className="field"><span>Hóa đơn gốc *</span><select name="invoice" value={invoiceId} onChange={e=>{setInvoiceId(e.target.value);const next=eligible.find(i=>i.id===e.target.value);setMedicineId(next?.items[0]?.id||'')}}>{eligible.map(i=><option key={i.id} value={i.id}>{i.id} • {i.customer} • {money(invoiceTotal(i))}</option>)}</select></label>{invoice&&<div className="selected-invoice-info"><span><Icon name="invoice"/></span><div><strong>{invoice.customer}</strong><small>{invoice.date} • {invoice.employee} • {invoice.payment}</small></div><Badge kind="ok">{invoice.status}</Badge></div>}<label className="field"><span>Sản phẩm trả *</span><select name="medicine" value={medicineId} onChange={e=>setMedicineId(e.target.value)}>{invoice?.items.map(i=><option key={i.id} value={i.id}>{i.name} • Đã mua {i.quantity} • Đã trả {i.returned}</option>)}</select></label><label className="field"><span>Số lượng trả *</span><input name="quantity" type="number" min="1" max={(item?.quantity||1)-(item?.returned||0)} defaultValue="1" required/><small className="field-help">Tối đa {(item?.quantity||0)-(item?.returned||0)} {item?.unit}. Không thể vượt số lượng đã mua trừ số đã trả.</small></label><label className="field"><span>Lý do trả hàng *</span><select name="reason" required><option>Sản phẩm còn nguyên, khách đổi nhu cầu</option><option>Bao bì hư hỏng khi nhận hàng</option><option>Giao nhầm sản phẩm</option><option>Lỗi chất lượng sản phẩm</option></select></label>{item&&<div className="refund-preview"><div><span>Đơn giá gốc</span><strong>{money(item.price)}</strong></div><div><span>Giảm giá hóa đơn</span><strong>{item.discount}%</strong></div><div><span>Hoàn tiền dự kiến (1 sản phẩm)</span><strong>{money(item.price*(1-item.discount/100))}</strong></div></div>}</div><div className="promotion-rule-note"><Icon name="help"/><span>Sản phẩm chỉ nhập lại kho bán hàng sau khi được kiểm tra điều kiện bảo quản và phiếu trả được duyệt.</span></div><div className="dialog__footer"><Button variant="secondary" onClick={onClose}>Hủy bỏ</Button><Button type="submit">Tạo phiếu trả</Button></div></form></section></div>}

function ReturnDetail({record,onClose,onApprove,onReject}:{record:ReturnRecord;onClose:()=>void;onApprove:()=>void;onReject:()=>void}){const pending=record.status==='Chờ duyệt';function handlePrint(){printHtmlDirect(`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Phiếu trả hàng ${record.id}</title><style>@page{size:A4 portrait;margin:15mm}body{font-family:'Be Vietnam Pro',Arial,sans-serif;color:#18241e;margin:0;padding:0;background:white}table{width:100%;border-collapse:collapse;margin:12px 0}th,td{border:1px solid #ddd;padding:8px;text-align:left;font-size:12px}th{background:#f5f5f5;color:#16834a}h1{color:#16834a;font-size:18px}</style></head><body><h1>🏥 PHARMASOFT — PHIẾU TRẢ HÀNG</h1><p>Mã phiếu: <strong>${record.id}</strong> | Ngày: ${record.date}</p><table><tr><th>Khách hàng</th><td>${record.customer}</td><th>Nhân viên</th><td>${record.employee}</td></tr><tr><th>Hóa đơn gốc</th><td>${record.invoiceId}</td><th>Trạng thái</th><td>${record.status}</td></tr><tr><th>Sản phẩm trả</th><td>${record.medicine}</td><th>Số lượng</th><td>${record.quantity}</td></tr></table><p><strong>Lý do:</strong> ${record.reason}</p><div style="border:2px solid #16834a;border-radius:8px;padding:12px;margin-top:16px;text-align:right"><div style="font-size:11px;color:#666">Số tiền hoàn lại</div><div style="font-size:22px;font-weight:700;color:#16834a">${record.refund.toLocaleString('vi-VN')} VNĐ</div></div></body></html>`)}return <div className="dialog-layer"><section className="dialog return-detail-dialog print-return"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT TRẢ HÀNG</div><h2>{record.id}</h2><p>Hóa đơn gốc: {record.invoiceId} • {record.date}</p></div><Badge kind={statusKind(record.status)}>{record.status}</Badge><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div><div className="return-detail-info"><div><small>KHÁCH HÀNG</small><strong>{record.customer}</strong></div><div><small>NHÂN VIÊN TIẾP NHẬN</small><strong>{record.employee}</strong></div><div><small>SẢN PHẨM</small><strong>{record.medicine}</strong></div><div><small>SỐ LƯỢNG TRẢ</small><strong>{record.quantity}</strong></div></div><div className="return-reason"><small>LÝ DO TRẢ HÀNG</small><p>{record.reason}</p></div><div className="refund-total"><span>Số tiền hoàn lại</span><strong>{money(record.refund)}</strong></div><div className="dialog__footer inventory-detail-actions"><button className="simulate-fail" disabled={!pending} onClick={onReject}>Từ chối</button><Button variant="secondary" icon="download" onClick={handlePrint}>In phiếu trả</Button>{pending&&<Button icon="check" onClick={onApprove}>Duyệt trả hàng</Button>}</div></section></div>}

function ConfirmDanger({title,text,action,onClose,onConfirm}:{title:string;text:string;action:string;onClose:()=>void;onConfirm:()=>void}){return <div className="dialog-layer"><section className="confirm-dialog"><span className="confirm-icon red"><Icon name="close"/></span><h2>{title}</h2><p>{text}</p><div><Button variant="secondary" onClick={onClose}>Quay lại</Button><button className="danger-button" onClick={onConfirm}>{action}</button></div></section></div>}
