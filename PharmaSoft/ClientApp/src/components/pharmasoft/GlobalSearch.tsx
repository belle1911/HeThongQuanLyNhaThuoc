import { useEffect, useRef, useState } from 'react'
import { Icon, IconName } from './App'
import { api } from '@/lib/api'

/**
 * Ô tìm kiếm toàn hệ thống trên thanh trên cùng: gọi GET /api/search (server chỉ trả dữ liệu vai trò được xem).
 * Ctrl + K để mở nhanh, phím mũi tên để chọn, Enter để mở kết quả.
 */
type Hit = { id: string; name: string; detail: string; invoiceId?: string }
type Results = { products: Hit[]; orders: Hit[]; customers: Hit[] }
type Row = Hit & { group: keyof Results }

const GROUPS: { key: keyof Results; label: string; icon: IconName }[] = [
  { key: 'products', label: 'Thuốc', icon: 'package' },
  { key: 'orders', label: 'Đơn hàng / hóa đơn', icon: 'invoice' },
  { key: 'customers', label: 'Khách hàng', icon: 'customers' },
]

export function GlobalSearch({ role, menus, onOpen }: { role: string; menus: string[]; onOpen: (route: string, target?: string) => void }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Results | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  // Ctrl/⌘ + K: mở ô tìm kiếm
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); inputRef.current?.focus(); setOpen(true) } }
    const onClick = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('keydown', onKey); document.addEventListener('mousedown', onClick)
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onClick) }
  }, [])

  useEffect(() => {
    const term = query.trim()
    if (term.length < 2) { setResults(null); return }
    setLoading(true)
    const timer = window.setTimeout(() => {
      api<Results>(`/search?q=${encodeURIComponent(term)}`).then(r => { setResults(r); setActive(0) }).catch(() => setResults({ products: [], orders: [], customers: [] })).finally(() => setLoading(false))
    }, 250)
    return () => window.clearTimeout(timer)
  }, [query])

  const rows: Row[] = results ? GROUPS.flatMap(g => results[g.key].map(h => ({ ...h, group: g.key }))) : []

  function openRow(row: Row) {
    // Mở đúng màn hình mà vai trò hiện tại được phép vào
    const isCustomer = role === 'customer'
    if (row.group === 'products') onOpen(isCustomer ? 'Cửa hàng thuốc' : menus.includes('Quản lý thuốc') ? 'Quản lý thuốc' : 'Bán hàng', row.id)
    else if (row.group === 'orders') onOpen(isCustomer ? 'Đơn hàng & Hóa đơn' : 'Hóa đơn', isCustomer ? row.id : row.invoiceId || row.id)
    else onOpen(menus.includes('Khách hàng') ? 'Khách hàng' : 'Bán hàng')
    setOpen(false); setQuery('')
  }

  return <div className="global-search" ref={boxRef}>
    <Icon name="search" size={19} />
    <input ref={inputRef} aria-label="Tìm kiếm toàn hệ thống" placeholder="Tìm thuốc, hóa đơn, khách hàng..." value={query}
      onFocus={() => setOpen(true)} onChange={e => { setQuery(e.target.value); setOpen(true) }}
      onKeyDown={e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, rows.length - 1)) }
        if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
        if (e.key === 'Enter' && rows[active]) openRow(rows[active])
        if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur() }
      }} />
    <kbd>Ctrl K</kbd>
    {open && query.trim().length >= 2 && <div className="global-search__panel" role="listbox">
      {loading && !results ? <div className="global-search__empty"><span className="spinner" /> Đang tìm...</div>
        : rows.length === 0 ? <div className="global-search__empty">Không tìm thấy kết quả cho “{query.trim()}”</div>
          : GROUPS.filter(g => results?.[g.key].length).map(g => <div key={g.key} className="global-search__group"><small>{g.label}</small>
            {rows.filter(r => r.group === g.key).map(r => { const index = rows.indexOf(r); return <button key={g.key + r.id} role="option" aria-selected={index === active} className={index === active ? 'active' : ''} onMouseEnter={() => setActive(index)} onClick={() => openRow(r)}><span><Icon name={g.icon} size={15} /></span><div><strong>{r.group === 'orders' ? `${r.id} • ${r.name}` : r.name}</strong><em>{r.group === 'products' ? r.id + ' • ' : ''}{r.detail}</em></div></button> })}
          </div>)}
    </div>}
  </div>
}
