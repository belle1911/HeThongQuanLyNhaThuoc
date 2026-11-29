import { fetchAudit, reload, useCollection, type AuditRow } from '@/lib/persist'
import { api, errorMessage } from '@/lib/api'
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Icon } from './App'
import { DemoProduct, deriveStatus, useDemoCommerce } from './DemoCommerce'
import { exportToExcel, MEDICINE_COLUMNS, readExcelRows } from '@/lib/excel'
import { ProductBarcode } from './ProductBarcode'
import { ProductImage } from './ProductImage'

type Medicine = DemoProduct
type Category = { id: string; name: string; count?: number; description: string; status: 'Đang sử dụng' | 'Tạm ẩn'; updatedAt?: string }
type Batch = { number: string; manufactured: string; expiry: string; quantity: number; purchase: number; supplier: string; status: string }

const money = (value: number) => `${value.toLocaleString('vi-VN')} VNĐ`
type StockBatch = { id: string; name: string; batch: string; warehouse: string; quantity: number; expiry: string; price: number; status: string }
type ReceiptBatch = { batch: string; supplier: string; manufactured?: string; medicine: string }
/** Các lô của một thuốc, lấy từ tồn kho theo lô và phiếu nhập trên máy chủ. */
function useBatches(medicine: Medicine): Batch[] {
  const stock = useCollection<StockBatch[]>('inventory-stock', [])
  const receipts = useCollection<ReceiptBatch[]>('inventory-receipts', [])
  return useMemo(() => stock
    .filter(s => s.id === medicine.id || s.name.trim().toLowerCase() === medicine.name.trim().toLowerCase())
    .map(s => { const r = receipts.find(x => x.batch === s.batch); return { number: s.batch, manufactured: r?.manufactured || '—', expiry: s.expiry, quantity: s.quantity, purchase: s.price, supplier: r?.supplier || s.warehouse, status: s.status } }),
  [stock, receipts, medicine.id, medicine.name])
}

export function MedicineManagement({ initialTab, initialScanCode, canViewHistory = false }: { initialTab: 'medicines' | 'categories'; initialScanCode?: string; canViewHistory?: boolean }) {
  const [tab, setTab] = useState<'medicines' | 'categories'>(initialTab)
  const {products:medicines,setProducts:setMedicines,orders}=useDemoCommerce()
  /** Lưu danh sách thuốc; server giữ tồn / hạn dùng theo lô và có thể từ chối dữ liệu sai → tải lại bản trên server sau khi lưu. */
  const saveProducts=(next:Medicine[])=>{setMedicines(next);window.setTimeout(()=>void reload('products'),1500)}
  const invoices = useCollection<Array<{ items: Array<{ id: string }> }>>('invoices', [])
  const stockLots = useCollection<Array<{ id: string; quantity: number }>>('inventory-stock', [])
  const [formError, setFormError] = useState('')
  const categories = useCollection<Category[]>('categories',[])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('Tất cả danh mục')
  const [stock, setStock] = useState('Tất cả tồn kho')
  const [expiry, setExpiry] = useState('Tất cả hạn dùng')
  const [sort, setSort] = useState('Tên A–Z')
  const [dialog, setDialog] = useState<'medicine-form' | 'detail' | 'delete-medicine' | 'import' | 'category-form' | 'category-detail' | 'delete-category' | 'batch' | null>(null)
  const [selected, setSelected] = useState<Medicine | null>(null)
  const [selectedCategory, setSelectedCategory] = useState<Category | null>(null)
  const [selectedBatch, setSelectedBatch] = useState<Batch | null>(null)
  const [editing, setEditing] = useState(false)
  const [detailTab, setDetailTab] = useState<'info' | 'batches' | 'history'>('info')
  const [toast, setToast] = useState('')
  const [categoryQuery, setCategoryQuery] = useState('')
  const [page, setPage] = useState(1)
  const pageSize = 10
  const filtered = useMemo(() => {
    const result = medicines.filter(m => (m.name.toLowerCase().includes(query.toLowerCase()) || m.id.toLowerCase().includes(query.toLowerCase()) || m.barcode.includes(query)) &&
      (category === 'Tất cả danh mục' || m.category === category) &&
      (stock === 'Tất cả tồn kho' || (stock === 'Còn hàng' && m.stock > m.minimum) || (stock === 'Sắp hết' && m.stock > 0 && m.stock <= m.minimum) || (stock === 'Hết hàng' && m.stock === 0)) &&
      (expiry === 'Tất cả hạn dùng' || m.status === expiry))
    return [...result].sort((a,b) => sort === 'Tên A–Z' ? a.name.localeCompare(b.name) : sort === 'Giá tăng dần' ? a.price-b.price : sort === 'Giá giảm dần' ? b.price-a.price : sort === 'Tồn kho tăng dần' ? a.stock-b.stock : b.stock-a.stock)
  }, [medicines, query, category, stock, expiry, sort])
  const stats = useMemo(() => {
    const status = medicines.map(m => deriveStatus(m))
    return { low: medicines.filter((m, i) => status[i] !== 'Đã hết hạn' && m.stock > 0 && m.stock < m.minimum).length, near: status.filter(s => s === 'Sắp hết hạn').length, expired: status.filter(s => s === 'Đã hết hạn').length }
  }, [medicines])
  const countOf = (name: string) => medicines.filter(m => m.category === name).length
  const filteredCategories = categories.filter(c => c.name.toLowerCase().includes(categoryQuery.toLowerCase()))
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const paginated = useMemo(() => filtered.slice((page-1)*pageSize, page*pageSize), [filtered, page])

  useEffect(()=>{
    if(!initialScanCode)return
    const medicine=medicines.find(item=>item.id.toLowerCase()===initialScanCode.toLowerCase()||item.barcode.toLowerCase()===initialScanCode.toLowerCase())
    if(medicine){
      setTab('medicines')
      setQuery(initialScanCode)
      setPage(1)
      openMedicine(medicine)
    }
  },[initialScanCode,medicines])

  function handleExport(){
    const rows = filtered.map(m => ({
      id: m.id, name: m.name, category: m.category, unit: m.unit,
      stock: m.stock, price: m.price.toLocaleString('vi-VN') + ' VNĐ', expiry: m.expiry, status: m.status
    } as Record<string, unknown>))
    exportToExcel(MEDICINE_COLUMNS, rows, 'danh-sach-thuoc')
    notify('Đang tải file Excel danh mục thuốc...')
  }

  function notify(message: string) { setToast(message); window.setTimeout(() => setToast(''), 3000) }
  function openMedicine(medicine: Medicine) { setSelected(medicine); setDetailTab('info'); setDialog('detail') }
  function saveMedicine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = (key: string) => String(data.get(key) || '')
    // Kiểm tra dữ liệu: mã/mã vạch không trùng, giá bán > 0, giá nhập không âm
    const nextNumber = Math.max(0, ...medicines.map(m => Number(m.id.replace(/\D/g, '')) || 0)) + 1
    const id = value('id').trim() || `MED-${String(nextNumber).padStart(4,'0')}`
    const others = medicines.filter(m => !(editing && selected && m.id === selected.id))
    const barcode = value('barcode').trim()
    const price = Number(value('price').replace(/\D/g,'')), purchase = Number(value('purchase').replace(/\D/g,''))
    const error = !value('name').trim() ? 'Vui lòng nhập tên thuốc.'
      : others.some(m => m.id.toLowerCase() === id.toLowerCase()) ? `Mã thuốc ${id} đã tồn tại.`
      : barcode && others.some(m => m.barcode === barcode) ? `Mã vạch ${barcode} đã được dùng cho thuốc khác.`
      : !(price > 0) ? 'Giá bán phải lớn hơn 0.'
      : Number(value('minimum')) < 0 ? 'Tồn kho tối thiểu không được âm.'
      : !(Number(value('discount') || 0) >= 0 && Number(value('discount') || 0) <= 90) ? 'Giảm giá sản phẩm phải từ 0 đến 90%.'
      : ''
    if (error) { setFormError(error); return }
    if (purchase > price) notify('Lưu ý: giá nhập đang cao hơn giá bán')
    setFormError('')
    const medicine: Medicine = {
      id, name: value('name'), barcode: barcode || id, image: value('image') || undefined, ingredient: value('ingredient'), category: value('category'), unit: value('unit'),
      purchase, price, stock: selected?.stock || 0, expiry: selected?.expiry || 'Chưa có lô', status: selected?.status || 'Chưa nhập kho',
      manufacturer: value('manufacturer'), origin: value('origin'), form: value('form'), strength: value('strength'), minimum: Number(value('minimum')), description: value('description'), color: selected?.color || 'green',
      listed:selected?.listed??true,discontinued:selected?.discontinued,featured:selected?.featured??false,newArrival:selected?.newArrival??!editing,discount:Number(value('discount')||0),prescription:data.get('prescription')==='on',
    }
    saveProducts(editing && selected ? medicines.map(m => m.id === selected.id ? medicine : m) : [medicine, ...medicines])
    setDialog(null); notify(editing ? 'Cập nhật thuốc thành công' : 'Đã thêm thuốc vào danh mục')
  }
  /** Lưu danh mục qua server: tên không trùng, mã tự tăng; đổi tên thì server cập nhật luôn danh mục của các thuốc và khuyến mãi. */
  async function saveCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget)
    try {
      const res = await api<{ message: string }>('/categories', { body: { id: editing && selectedCategory ? selectedCategory.id : null, name: String(data.get('name') || ''), description: String(data.get('description') || '') } })
      await reload('categories', 'products', 'promotions'); setDialog(null); notify(res.message)
    } catch (reason) { notify(errorMessage(reason, 'Không lưu được danh mục.')) }
  }
  /** Thuốc đã có giao dịch (đơn hàng, hóa đơn, lô tồn kho) chỉ được ngừng kinh doanh (xóa mềm) để giữ lịch sử. */
  const hasTransactions = (m: Medicine) => orders.some(o => o.items.some(i => i.productId === m.id)) || invoices.some(i => i.items.some(x => x.id === m.id)) || stockLots.some(l => l.id === m.id && l.quantity > 0)
  function deleteMedicine() {
    if (!selected) return
    if (hasTransactions(selected)) { saveProducts(medicines.map(m => m.id === selected.id ? { ...m, discontinued: true, listed: false } : m)); notify('Thuốc đã có giao dịch nên được chuyển sang Ngừng kinh doanh') }
    else { saveProducts(medicines.filter(m => m.id !== selected.id)); notify('Đã xóa thuốc khỏi danh mục') }
    setDialog(null)
  }
  function restoreMedicine(m: Medicine) { saveProducts(medicines.map(x => x.id === m.id ? { ...x, discontinued: false, listed: true } : x)); setDialog(null); notify(`${m.name} đã được kinh doanh trở lại`) }
  async function deleteCategory() {
    if (!selectedCategory) return
    try { const res = await api<{ message: string }>(`/categories/${encodeURIComponent(selectedCategory.id)}`, { method: 'DELETE' }); await reload('categories'); setDialog(null); notify(res.message) }
    catch (reason) { setDialog(null); notify(errorMessage(reason, 'Không xóa được danh mục.')) }
  }

  return <div className="medicine-module">
    <div className="medicine-tabs"><button className={tab === 'medicines' ? 'active' : ''} onClick={() => setTab('medicines')}><Icon name="package" />Danh sách thuốc <span>{medicines.length}</span></button><button className={tab === 'categories' ? 'active' : ''} onClick={() => setTab('categories')}><Icon name="clipboard" />Danh mục thuốc <span>{categories.length}</span></button></div>
    {tab === 'medicines' ? <>
      <div className="medicine-summary">
        <div className="card"><span className="medicine-stat green"><Icon name="package" /></span><div><small>Tổng sản phẩm</small><strong>{medicines.length.toLocaleString('vi-VN')}</strong><em>{medicines.filter(m=>m.listed!==false).length} sản phẩm đang bán</em></div></div>
        <div className="card"><span className="medicine-stat amber"><Icon name="archive" /></span><div><small>Sắp hết hàng</small><strong>{stats.low}</strong><em>Dưới mức tồn tối thiểu</em></div></div>
        <div className="card"><span className="medicine-stat orange"><Icon name="calendar" /></span><div><small>Sắp hết hạn</small><strong>{stats.near}</strong><em>Trong vòng 90 ngày</em></div></div>
        <div className="card"><span className="medicine-stat red"><Icon name="close" /></span><div><small>Đã hết hạn</small><strong>{stats.expired}</strong><em>Cần xử lý ngay</em></div></div>
      </div>
      <section className="card medicine-table-card">
        <div className="medicine-toolbar-top"><div className="table-search medicine-search"><Icon name="search" size={17} /><input value={query} onChange={e => {setQuery(e.target.value);setPage(1)}} placeholder="Tìm tên, mã thuốc hoặc barcode..." /></div><Button variant="secondary" icon="download" onClick={() => setDialog('import')}>Nhập dữ liệu</Button><Button variant="secondary" icon="file" onClick={handleExport}>Xuất dữ liệu</Button><Button icon="plus" onClick={() => { setSelected(null); setEditing(false); setFormError(''); setDialog('medicine-form') }}>Thêm thuốc</Button></div>
        <div className="medicine-filters">
          <select value={category} onChange={e => {setCategory(e.target.value);setPage(1)}}><option>Tất cả danh mục</option>{categories.map(c => <option key={c.id}>{c.name}</option>)}</select>
          <select value={stock} onChange={e => {setStock(e.target.value);setPage(1)}}><option>Tất cả tồn kho</option><option>Còn hàng</option><option>Sắp hết</option><option>Hết hàng</option></select>
          <select value={expiry} onChange={e => {setExpiry(e.target.value);setPage(1)}}><option>Tất cả hạn dùng</option><option>Sắp hết hạn</option><option>Đã hết hạn</option><option>Còn hàng</option></select>
          <span className="filter-spacer" /><label>Sắp xếp:<select value={sort} onChange={e => setSort(e.target.value)}><option>Tên A–Z</option><option>Giá tăng dần</option><option>Giá giảm dần</option><option>Tồn kho tăng dần</option><option>Tồn kho giảm dần</option></select></label>
          {(query || category !== 'Tất cả danh mục' || stock !== 'Tất cả tồn kho' || expiry !== 'Tất cả hạn dùng') && <button className="clear-filter" onClick={() => {setQuery('');setCategory('Tất cả danh mục');setStock('Tất cả tồn kho');setExpiry('Tất cả hạn dùng');setPage(1)}}><Icon name="close" size={13} />Xóa bộ lọc</button>}
        </div>
        <div className="table-wrap medicine-table-wrap"><table className="medicine-data-table"><thead><tr><th>STT</th><th>THUỐC</th><th>MÃ / BARCODE</th><th>HOẠT CHẤT</th><th>DANH MỤC</th><th>ĐƠN VỊ</th><th>GIÁ NHẬP</th><th>GIÁ BÁN</th><th>TỒN KHO</th><th>HẠN DÙNG</th><th>TRẠNG THÁI</th><th /></tr></thead><tbody>{paginated.map((m, index) => <tr key={m.id} onDoubleClick={() => openMedicine(m)}>
          <td style={{textAlign:'center',fontWeight:600,color:'#7d8b83'}}>{(page - 1) * pageSize + index + 1}</td>
          <td><button className="medicine-identity" onClick={() => openMedicine(m)}><ProductImage className="medicine-product-image" name={m.name} image={m.image} strength={m.strength} color={m.color}/><div><strong>{m.name}</strong><small>{m.manufacturer}</small></div></button></td>
          <td><strong className="medicine-code">{m.id}</strong><small className="barcode">{m.barcode}</small></td><td><span className="ingredient">{m.ingredient}</span></td><td><span className="category-tag">{m.category}</span></td><td>{m.unit}</td><td>{money(m.purchase)}</td><td><strong>{money(m.price)}</strong></td><td><strong className={m.stock <= m.minimum ? 'stock-low' : ''}>{m.stock}</strong><small>Tối thiểu: {m.minimum}</small></td><td><span className={m.status.includes('hạn') || m.status.includes('Đã') ? 'expiry-warning' : ''}>{m.expiry}</span></td><td>{m.discontinued ? <Badge kind="neutral">Ngừng kinh doanh</Badge> : <Badge kind={m.status === 'Đã hết hạn' ? 'danger' : m.status.includes('Sắp') ? 'warning' : m.status === 'Chưa nhập kho' ? 'neutral' : 'ok'}>{m.status}</Badge>}</td>
          <td><div className="medicine-row-actions"><button title="Xem chi tiết" onClick={() => openMedicine(m)}><Icon name="file" /></button><button title="Chỉnh sửa" onClick={() => {setSelected(m);setEditing(true);setFormError('');setDialog('medicine-form')}}><Icon name="settings" /></button><button className="delete" title={m.discontinued ? 'Kinh doanh lại' : 'Xóa / ngừng kinh doanh'} onClick={() => {setSelected(m);setDialog('delete-medicine')}}><Icon name={m.discontinued ? 'check' : 'close'} /></button></div></td>
        </tr>)}</tbody></table>{filtered.length === 0 && <div className="empty-state"><div><Icon name="search" /></div><strong>Không tìm thấy thuốc phù hợp</strong><span>Hãy thay đổi từ khóa hoặc xóa các bộ lọc hiện tại.</span><Button variant="secondary" onClick={() => {setQuery('');setCategory('Tất cả danh mục');setStock('Tất cả tồn kho');setExpiry('Tất cả hạn dùng');setPage(1)}}>Xóa bộ lọc</Button></div>}</div>
        <div className="pagination"><span>Hiển thị <strong>{paginated.length}</strong> trong tổng số <strong>{filtered.length}</strong> thuốc</span><div><button disabled={page<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>‹</button>{Array.from({length:totalPages},(_,i)=>i+1).map(p=><button key={p} className={page===p?'active':''} onClick={()=>setPage(p)}>{p}</button>)}<button disabled={page>=totalPages} onClick={()=>setPage(p=>Math.min(totalPages,p+1))}>›</button></div></div>
      </section>
    </> : <>
      <div className="category-heading"><div><h2>Danh mục thuốc</h2><p>Tổ chức sản phẩm theo nhóm để dễ dàng tìm kiếm và báo cáo.</p></div><Button icon="plus" onClick={() => {setEditing(false);setSelectedCategory(null);setDialog('category-form')}}>Thêm danh mục</Button></div>
      <section className="card categories-card"><div className="category-toolbar"><div className="table-search"><Icon name="search" size={17} /><input value={categoryQuery} onChange={e => setCategoryQuery(e.target.value)} placeholder="Tìm kiếm danh mục..." /></div><span>{filteredCategories.length} danh mục</span></div>
        <div className="category-grid">{filteredCategories.map((item,index) => <article className="category-item" key={item.id}><div className="category-item-top"><span className={`category-icon cat-${index%5}`}><Icon name="clipboard" /></span><div className="category-menu"><button onClick={() => {setEditing(true);setSelectedCategory(item);setDialog('category-form')}}><Icon name="settings" /></button><button onClick={() => {setSelectedCategory(item);setDialog('delete-category')}}><Icon name="close" /></button></div></div><button className="category-content" onClick={() => {setSelectedCategory(item);setDialog('category-detail')}}><strong>{item.name}</strong><p>{item.description}</p></button><div className="category-meta"><span><b>{countOf(item.name)}</b> sản phẩm</span><Badge kind={item.status === 'Tạm ẩn' ? 'warning' : 'ok'}>{item.status}</Badge></div></article>)}</div>
      </section>
    </>}

    {dialog === 'medicine-form' && <MedicineForm error={formError} medicine={selected} editing={editing} categories={categories} onClose={() => setDialog(null)} onSubmit={saveMedicine} />}
    {dialog === 'detail' && selected && <MedicineDetail medicine={selected} tab={detailTab} setTab={setDetailTab} onClose={() => setDialog(null)} onEdit={() => {setEditing(true);setFormError('');setDialog('medicine-form')}} onBatch={(batch) => {setSelectedBatch(batch);setDialog('batch')}} canViewHistory={canViewHistory} />}
    {dialog === 'batch' && selectedBatch && <BatchDialog batch={selectedBatch} onClose={() => {setDialog('detail');setSelectedBatch(null)}} />}
    {dialog === 'delete-medicine' && selected && (selected.discontinued
      ? <ConfirmDialog title="Kinh doanh lại thuốc này?" text={`${selected.name} đang ngừng kinh doanh. Thuốc sẽ được bán lại tại quầy và cửa hàng online.`} confirm="Kinh doanh lại" onClose={() => setDialog(null)} onConfirm={() => restoreMedicine(selected)} />
      : <ConfirmDialog title={hasTransactions(selected) ? 'Ngừng kinh doanh thuốc?' : 'Xóa thuốc khỏi danh mục?'} text={hasTransactions(selected) ? `${selected.name} đã có đơn hàng, hóa đơn hoặc lô tồn kho nên sẽ được chuyển sang Ngừng kinh doanh (xóa mềm) để giữ lịch sử giao dịch.` : `${selected.name} chưa phát sinh giao dịch nên sẽ bị xóa hẳn khỏi danh sách.`} confirm={hasTransactions(selected) ? 'Ngừng kinh doanh' : 'Xóa thuốc'} danger onClose={() => setDialog(null)} onConfirm={deleteMedicine} />)}
    {dialog === 'import' && <ImportDialog medicines={medicines} categories={categories.map(c=>c.name)} onClose={() => setDialog(null)} onImport={(rows, summary) => {const ids=new Set(rows.map(r=>r.id));saveProducts([...rows.filter(r=>!medicines.some(m=>m.id===r.id)),...medicines.map(m=>ids.has(m.id)?rows.find(r=>r.id===m.id)!:m)]);setDialog(null);notify(summary)}} />}
    {dialog === 'category-form' && <CategoryForm category={selectedCategory} editing={editing} onClose={() => setDialog(null)} onSubmit={saveCategory} />}
    {dialog === 'category-detail' && selectedCategory && <div className="dialog-layer"><section className="dialog category-detail-dialog"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT DANH MỤC</div><h2>{selectedCategory.name}</h2><p>{selectedCategory.id}</p></div><button className="icon-button" onClick={() => setDialog(null)}><Icon name="close" /></button></div><div className="category-detail-body"><span className="category-detail-icon"><Icon name="clipboard" /></span><p>{selectedCategory.description}</p><div><span><small>SỐ SẢN PHẨM</small><strong>{countOf(selectedCategory.name)}</strong></span><span><small>TRẠNG THÁI</small><Badge kind={selectedCategory.status === 'Tạm ẩn' ? 'warning' : 'ok'}>{selectedCategory.status}</Badge></span><span><small>CẬP NHẬT GẦN NHẤT</small><strong>{selectedCategory.updatedAt || '—'}</strong></span></div></div><div className="dialog__footer report-footer"><Button variant="secondary" onClick={() => setDialog(null)}>Đóng</Button><Button icon="settings" onClick={() => {setEditing(true);setDialog('category-form')}}>Chỉnh sửa</Button></div></section></div>}
    {dialog === 'delete-category' && selectedCategory && <ConfirmDialog title="Xóa danh mục?" text={`Danh mục “${selectedCategory.name}” có ${countOf(selectedCategory.name)} sản phẩm. Bạn cần chuyển các sản phẩm sang danh mục khác trước khi xóa.`} confirm="Xóa danh mục" danger onClose={() => setDialog(null)} onConfirm={deleteCategory} />}
    {toast && <div className="toast"><span><Icon name="check" /></span><div><strong>{toast}</strong><small>Dữ liệu đã được cập nhật trên hệ thống.</small></div><button onClick={() => setToast('')}><Icon name="close" /></button></div>}
  </div>
}

function MedicineForm({ error, medicine, editing, categories, onClose, onSubmit }: { error?: string; medicine: Medicine | null; editing: boolean; categories: Category[]; onClose: () => void; onSubmit: (e: FormEvent<HTMLFormElement>) => void }) {
  const [preview, setPreview] = useState(medicine?.image || '')
  const [imageError, setImageError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (!['image/jpeg','image/png','image/webp'].includes(file.type)) {
      setImageError('Chỉ hỗ trợ ảnh JPG, PNG hoặc WebP.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setImageError('Ảnh không được vượt quá 5 MB.')
      return
    }
    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      const scale = Math.min(1, 600 / Math.max(image.width, image.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      const context = canvas.getContext('2d')
      try {
        if (!context) throw new Error('Không tạo được vùng xử lý ảnh.')
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        setPreview(canvas.toDataURL('image/jpeg', 0.78))
        setImageError('')
      } catch {
        setImageError('Không thể xử lý ảnh này. Vui lòng chọn ảnh JPG, PNG hoặc WebP khác.')
      }
      URL.revokeObjectURL(objectUrl)
    }
    image.onerror = () => {
      setImageError('Không thể đọc ảnh này. Vui lòng chọn ảnh khác.')
      URL.revokeObjectURL(objectUrl)
    }
    image.src = objectUrl
  }
  return <div className="dialog-layer"><section className="dialog medicine-form-dialog"><div className="dialog__header"><div><div className="eyebrow">{editing ? 'CHỈNH SỬA SẢN PHẨM' : 'SẢN PHẨM MỚI'}</div><h2>{editing ? 'Cập nhật thông tin thuốc' : 'Thêm thuốc vào danh mục'}</h2><p>Nhập thông tin quản lý sản phẩm. Các trường có dấu * là bắt buộc.</p></div><button className="icon-button" onClick={onClose}><Icon name="close" /></button></div><form onSubmit={onSubmit}>{error&&<div className="auth-alert" role="alert"><Icon name="help"/><div><strong>Chưa lưu được</strong><span>{error}</span></div></div>}<input type="hidden" name="image" value={preview}/><div className="medicine-form-layout"><div className="medicine-image-upload" onClick={() => fileRef.current?.click()} style={{cursor:'pointer'}}><input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleFile} style={{display:'none'}} />{preview ? <ProductImage className="medicine-form-preview" name={medicine?.name||'Ảnh thuốc'} image={preview} strength={medicine?.strength} color={medicine?.color}/> : <ProductImage className="medicine-form-preview" name={medicine?.name||'Ảnh thuốc'} strength={medicine?.strength} color={medicine?.color}/>}<strong>{preview ? 'Đã tải ảnh lên' : 'Ảnh mặc định theo tên thuốc'}</strong><small>Chọn ảnh sản phẩm để thay ảnh minh họa</small><button type="button" onClick={(e) => { e.stopPropagation(); fileRef.current?.click() }}>{preview ? 'Chọn ảnh khác' : 'Tải ảnh sản phẩm'}</button>{imageError&&<small className="product-image-error" role="alert">{imageError}</small>}</div><div className="medicine-form-grid">
    <label className="field"><span>Mã thuốc *</span><input name="id" defaultValue={medicine?.id} placeholder="Tự động nếu để trống" readOnly={editing} title={editing ? 'Không đổi được mã thuốc đã tạo (lô, đơn hàng gắn theo mã)' : undefined} /></label><label className="field"><span>Tên thuốc *</span><input name="name" defaultValue={medicine?.name} placeholder="Ví dụ: Panadol Extra 500mg" required /></label>
    <label className="field"><span>Mã vạch / Barcode</span><input name="barcode" defaultValue={medicine?.barcode} placeholder="Để trống để dùng mã thuốc làm mã vạch nội bộ" /></label><label className="field"><span>Hoạt chất</span><input name="ingredient" defaultValue={medicine?.ingredient} placeholder="Tên hoạt chất chính" /></label>
    <label className="field"><span>Danh mục *</span><select name="category" defaultValue={medicine?.category || categories[0].name}>{categories.map(c => <option key={c.id}>{c.name}</option>)}</select></label><label className="field"><span>Nhà sản xuất</span><input name="manufacturer" defaultValue={medicine?.manufacturer} placeholder="Tên nhà sản xuất" /></label>
    <label className="field"><span>Nước sản xuất</span><input name="origin" defaultValue={medicine?.origin} placeholder="Ví dụ: Việt Nam" /></label><label className="field"><span>Đơn vị tính *</span><select name="unit" defaultValue={medicine?.unit || 'Hộp'}><option>Hộp</option><option>Chai</option><option>Tuýp</option><option>Vỉ</option><option>Gói</option><option>Viên</option></select></label>
    <label className="field"><span>Dạng bào chế</span><input name="form" defaultValue={medicine?.form} placeholder="Ví dụ: Viên nén bao phim" /></label><label className="field"><span>Hàm lượng</span><input name="strength" defaultValue={medicine?.strength} placeholder="Ví dụ: 500mg" /></label>
    <label className="field"><span>Giá nhập</span><div className="field__suffix"><input name="purchase" inputMode="numeric" defaultValue={medicine?.purchase} placeholder="0" /><span>VNĐ</span></div></label><label className="field"><span>Giá bán *</span><div className="field__suffix"><input name="price" inputMode="numeric" defaultValue={medicine?.price} placeholder="0" required /><span>VNĐ</span></div></label>
    <label className="field"><span>Tồn kho tối thiểu</span><input name="minimum" inputMode="numeric" defaultValue={medicine?.minimum || 10} /></label><label className="field"><span>Giảm giá sản phẩm (%)</span><input name="discount" type="number" min={0} max={90} step={1} defaultValue={medicine?.discount || 0} /></label><label className="check-field field--wide"><input type="checkbox" name="prescription" defaultChecked={medicine ? !!medicine.prescription : false} /><span>Thuốc kê đơn (Rx) — đơn online phải có đơn thuốc và được dược sĩ duyệt</span></label><label className="field field--wide"><span>Mô tả quản lý</span><textarea name="description" defaultValue={medicine?.description} placeholder="Ghi chú ngắn về sản phẩm..." /></label>
  </div></div><div className="medicine-advice-note"><Icon name="help" /><span>Chỉ nhập thông tin quản lý sản phẩm theo hồ sơ đã được phê duyệt. Không sử dụng phần mô tả để đưa ra khuyến nghị liều dùng.</span></div><div className="dialog__footer"><Button variant="secondary" onClick={onClose}>Hủy bỏ</Button><Button type="submit">{editing ? 'Lưu thay đổi' : 'Thêm thuốc'}</Button></div></form></section></div>
}

function MedicineDetail({ medicine, tab, setTab, onClose, onEdit, onBatch, canViewHistory }: { medicine: Medicine; tab: 'info'|'batches'|'history'; setTab: (t:'info'|'batches'|'history')=>void; onClose:()=>void; onEdit:()=>void; onBatch:(b:Batch)=>void; canViewHistory:boolean }) {
  const batches = useBatches(medicine)
  const [history, setHistory] = useState<AuditRow[] | null>(null)
  const [historyError, setHistoryError] = useState('')
  useEffect(() => {
    if (tab !== 'history' || !canViewHistory) return
    fetchAudit(50, 'products', medicine.id).then(setHistory).catch(reason => setHistoryError(errorMessage(reason)))
  }, [tab, medicine.id, canViewHistory])
  return <div className="dialog-layer"><section className="dialog medicine-detail-dialog"><div className="dialog__header medicine-detail-header"><ProductImage className="medicine-detail-image" name={medicine.name} image={medicine.image} strength={medicine.strength} color={medicine.color}/><div><div className="eyebrow">{medicine.id}</div><h2>{medicine.name}</h2><p>{medicine.manufacturer} • {medicine.origin}</p></div><Badge kind={medicine.status === 'Đã hết hạn'?'danger':medicine.status.includes('Sắp')?'warning':'ok'}>{medicine.status}</Badge><button className="icon-button" onClick={onClose}><Icon name="close" /></button></div><div className="detail-tabs"><button className={tab==='info'?'active':''} onClick={()=>setTab('info')}>Thông tin chung</button><button className={tab==='batches'?'active':''} onClick={()=>setTab('batches')}>Lô thuốc <span>{batches.length}</span></button><button className={tab==='history'?'active':''} onClick={()=>setTab('history')}>Lịch sử thay đổi</button></div>
  {tab === 'info' && <div className="medicine-info-body"><div className="medicine-detail-grid">{[['Mã thuốc',medicine.id],['Mã vạch / Barcode',medicine.barcode],['Hoạt chất',medicine.ingredient],['Danh mục',medicine.category],['Đơn vị tính',medicine.unit],['Dạng bào chế',medicine.form],['Hàm lượng',medicine.strength],['Giá nhập',money(medicine.purchase)],['Giá bán',money(medicine.price)],['Tồn kho',`${medicine.stock} ${medicine.unit}`],['Tồn tối thiểu',`${medicine.minimum} ${medicine.unit}`],['Hạn gần nhất',medicine.expiry],['Nhà sản xuất',medicine.manufacturer]].map(x=><div key={x[0]}><small>{x[0]}</small><strong>{x[1]}</strong></div>)}</div><ProductBarcode value={medicine.barcode}/><div className="medicine-description"><small>MÔ TẢ QUẢN LÝ</small><p>{medicine.description}</p></div></div>}
  {tab === 'batches' && <div className="batch-list"><div className="batch-summary"><span><small>TỔNG TỒN THEO LÔ</small><strong>{batches.reduce((a,b)=>a+b.quantity,0)} {medicine.unit}</strong></span><small>Lô mới được tạo khi duyệt phiếu nhập kho</small></div>{batches.length===0&&<div className="empty-state"><strong>Chưa có lô thuốc</strong><span>Tạo phiếu nhập kho để thêm lô cho sản phẩm này.</span></div>}{batches.map(batch=><button key={batch.number} onClick={()=>onBatch(batch)}><span className="batch-icon"><Icon name="box" /></span><div><strong>{batch.number}</strong><small>Nhập từ {batch.supplier}</small></div><span><small>SỐ LƯỢNG</small><strong>{batch.quantity} {medicine.unit}</strong></span><span><small>HẠN SỬ DỤNG</small><strong>{batch.expiry}</strong></span><Badge kind={batch.status==='Chờ bán'?'warning':'ok'}>{batch.status}</Badge><Icon name="chevron" size={14}/></button>)}</div>}
  {tab === 'history' && <div className="medicine-history">{!canViewHistory ? <div className="empty-state"><strong>Bạn không có quyền xem lịch sử</strong></div> : historyError ? <div className="empty-state"><strong>Không tải được lịch sử</strong><span>{historyError}</span></div> : history === null ? <div className="empty-state"><span className="spinner" /><span>Đang tải lịch sử từ máy chủ...</span></div> : history.length === 0 ? <div className="empty-state"><strong>Chưa có thay đổi nào được ghi nhận</strong></div> : history.map((x,i)=><div key={x.id}><span className={`history-dot h-${i%4}`}><Icon name={x.action==='CREATE'||x.action==='SEED'?'plus':x.action==='DELETE'?'close':'settings'} /></span><div><strong>{x.summary||x.action}</strong><small>{x.action==='UPDATE'?'Cập nhật thông tin':x.action==='CREATE'?'Tạo sản phẩm':x.action==='DELETE'?'Xóa sản phẩm':x.action}</small><em>{x.actor} • {x.at.replace('T',' ')}</em></div></div>)}</div>}
  <div className="dialog__footer medicine-detail-footer"><Button variant="secondary" onClick={onClose}>Đóng</Button><Button icon="settings" onClick={onEdit}>Chỉnh sửa thuốc</Button></div></section></div>
}

function BatchDialog({ batch, onClose }: { batch: Batch; onClose:()=>void }) {
  return <div className="dialog-layer"><section className="dialog batch-dialog"><div className="dialog__header"><div><div className="eyebrow">CHI TIẾT LÔ THUỐC</div><h2>{batch.number}</h2><p>Thông tin nhập kho và hạn sử dụng</p></div><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div><div className="batch-detail-grid">{[['Số lô',batch.number],['Ngày sản xuất',batch.manufactured],['Hạn sử dụng',batch.expiry],['Số lượng tồn',`${batch.quantity} hộp`],['Giá nhập',money(batch.purchase)],['Nhà cung cấp',batch.supplier]].map(x=><div key={x[0]}><small>{x[0]}</small><strong>{x[1]}</strong></div>)}</div><div className="batch-expiry-note"><Icon name="calendar"/><div><strong>Lô thuốc còn hạn sử dụng</strong><span>Hệ thống sẽ cảnh báo trước 90 ngày khi lô thuốc sắp hết hạn.</span></div></div><div className="dialog__footer report-footer"><Button onClick={onClose}>Hoàn tất</Button></div></section></div>
}

function CategoryForm({ category, editing, onClose, onSubmit }: { category: Category|null; editing:boolean; onClose:()=>void; onSubmit:(e:FormEvent<HTMLFormElement>)=>void }) {
  return <div className="dialog-layer"><section className="dialog category-form-dialog"><div className="dialog__header"><div><div className="eyebrow">{editing?'CHỈNH SỬA DANH MỤC':'DANH MỤC MỚI'}</div><h2>{editing?'Cập nhật danh mục':'Thêm danh mục thuốc'}</h2><p>Phân nhóm thuốc để quản lý và báo cáo hiệu quả.</p></div><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div><form onSubmit={onSubmit}><div className="category-form-body"><label className="field"><span>Tên danh mục *</span><input name="name" defaultValue={category?.name} placeholder="Ví dụ: Thuốc dị ứng" required /></label><label className="field"><span>Mô tả</span><textarea name="description" defaultValue={category?.description} placeholder="Mô tả ngắn về nhóm sản phẩm..." /></label></div><div className="dialog__footer"><Button variant="secondary" onClick={onClose}>Hủy bỏ</Button><Button type="submit">{editing?'Lưu thay đổi':'Thêm danh mục'}</Button></div></form></section></div>
}

function ConfirmDialog({ title, text, confirm, danger, onClose, onConfirm }: { title:string;text:string;confirm:string;danger?:boolean;onClose:()=>void;onConfirm:()=>void }) {
  return <div className="dialog-layer"><section className="confirm-dialog"><span className={`confirm-icon ${danger?'red':'green'}`}><Icon name={danger?'close':'check'}/></span><h2>{title}</h2><p>{text}</p><div><Button variant="secondary" onClick={onClose}>Hủy bỏ</Button><button className="danger-button" onClick={onConfirm}>{confirm}</button></div></section></div>
}

/** Cột Excel được nhận diện khi nhập (tiêu đề dòng 1). Thiếu cột nào thì giữ giá trị cũ. */
// Tồn kho và hạn dùng không nhập từ Excel: chỉ thay đổi qua phiếu nhập kho (theo lô)
const IMPORT_FIELDS: Record<string, keyof Medicine> = { 'Mã sản phẩm': 'id', 'Tên thuốc': 'name', 'Danh mục': 'category', 'Đơn vị': 'unit', 'Giá bán (VNĐ)': 'price', 'Giá nhập (VNĐ)': 'purchase', 'Hoạt chất': 'ingredient', 'Nhà sản xuất': 'manufacturer', 'Mã vạch': 'barcode', 'Tồn tối thiểu': 'minimum' }
const NUMERIC_FIELDS = new Set(['stock', 'price', 'purchase', 'minimum'])
function ImportDialog({ medicines, categories, onClose, onImport }: { medicines: Medicine[]; categories: string[]; onClose:()=>void; onImport:(rows:Medicine[], summary:string)=>void }) {
  const [file,setFile]=useState<File|null>(null)
  const [preview,setPreview]=useState<{rows:Medicine[];created:number;updated:number;skipped:number}|null>(null)
  const [error,setError]=useState('')
  const inputRef=useRef<HTMLInputElement>(null)
  async function choose(event:React.ChangeEvent<HTMLInputElement>){
    const picked=event.target.files?.[0]; if(!picked)return
    setError('');setPreview(null)
    if(picked.size>10*1024*1024){setError('Tệp vượt quá 10MB.');return}
    setFile(picked)
    try{
      const raw=await readExcelRows(picked)
      const byId=new Map(medicines.map(m=>[m.id.toLowerCase(),m]))
      // Mã mới tăng từ số lớn nhất đang có, không trùng mã đã xóa
      const maxNumber=Math.max(0,...medicines.map(m=>Number(m.id.replace(/\D/g,''))||0))
      let created=0,updated=0,skipped=0
      const rows:Medicine[]=[]
      for(const r of raw){
        const patch:Partial<Record<keyof Medicine,unknown>>={}
        for(const [label,key] of Object.entries(IMPORT_FIELDS)) if(r[label]!==undefined&&r[label]!=='') patch[key]=NUMERIC_FIELDS.has(key)?Number(String(r[label]).replace(/[^0-9]/g,''))||0:r[label]
        if(!patch.name&&!patch.id){skipped++;continue}
        const existing=patch.id?byId.get(String(patch.id).toLowerCase()):undefined
        if(existing){updated++;rows.push({...existing,...patch} as Medicine)}
        else{
          if(!patch.name||!(Number(patch.price)>0)||(categories.length>0&&!categories.includes(String(patch.category||'')))){skipped++;continue}
          created++
          const id=String(patch.id||`MED-${String(maxNumber+created).padStart(4,'0')}`)
          rows.push({id,name:String(patch.name),barcode:String(patch.barcode||id),ingredient:'',category:'',unit:'Hộp',purchase:0,price:0,stock:0,expiry:'Chưa có lô',status:'Chưa nhập kho',manufacturer:'',origin:'',form:'',strength:'',minimum:10,description:'',color:'green',listed:true,...patch} as Medicine)
        }
      }
      if(!rows.length)setError('Không tìm thấy dòng hợp lệ. Dòng đầu tiên phải là tiêu đề cột theo tệp mẫu (Mã sản phẩm, Tên thuốc, ...).')
      setPreview({rows,created,updated,skipped})
    }catch{setError('Không đọc được tệp. Hãy dùng .xlsx, .xls hoặc .csv theo mẫu.')}
  }
  function downloadTemplate(){
    const cols=Object.keys(IMPORT_FIELDS).map(label=>({key:IMPORT_FIELDS[label] as string,label,width:18}))
    exportToExcel(cols,medicines.slice(0,2).map(m=>({...m} as unknown as Record<string,unknown>)),'mau-nhap-thuoc')
  }
  return <div className="dialog-layer"><section className="dialog import-dialog"><div className="dialog__header"><div><div className="eyebrow">NHẬP DỮ LIỆU</div><h2>Nhập danh sách thuốc</h2><p>Dùng tệp Excel theo mẫu của PHARMASOFT. Trùng mã sản phẩm sẽ cập nhật, mã mới sẽ thêm vào danh mục.</p></div><button className="icon-button" onClick={onClose}><Icon name="close"/></button></div><div className="import-body"><input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" onChange={choose} style={{display:'none'}}/><button className={`drop-zone ${file?'has-file':''}`} onClick={()=>inputRef.current?.click()}><span><Icon name={file?'check':'download'} size={25}/></span><strong>{file?file.name:'Chọn tệp để nhập'}</strong><small>{preview?`${preview.created} thuốc mới • ${preview.updated} cập nhật • ${preview.skipped} dòng bỏ qua`:file?'Đang đọc tệp...':'Hỗ trợ .xlsx, .xls hoặc .csv • Tối đa 10MB'}</small></button><button className="template-link" onClick={downloadTemplate}><Icon name="file" size={15}/>Tải tệp mẫu nhập dữ liệu</button>{error&&<div className="auth-alert"><Icon name="help"/><div><strong>Không thể nhập</strong><span>{error}</span></div></div>}<div className="import-note"><Icon name="help"/><span>Các cột nhận diện: {Object.keys(IMPORT_FIELDS).join(', ')}.</span></div></div><div className="dialog__footer report-footer"><Button variant="secondary" onClick={onClose}>Hủy bỏ</Button><Button disabled={!preview||!preview.rows.length} onClick={()=>preview&&onImport(preview.rows,`Đã nhập ${preview.created} thuốc mới, cập nhật ${preview.updated} thuốc`)}>Nhập dữ liệu</Button></div></section></div>
}
