import { useEffect, useState } from 'react'
import { paginate, pageNumbers, PAGE_SIZE } from '../../lib/paging'

/** Phân trang cho một danh sách; về trang 1 khi resetKey (bộ lọc, tìm kiếm, tab) đổi. */
export function usePagination<T>(rows: T[], resetKey?: unknown, pageSize: number = PAGE_SIZE) {
  const [page, setPage] = useState(1)
  useEffect(() => { setPage(1) }, [resetKey])
  const result = paginate(rows, page, pageSize)
  return { ...result, setPage }
}

type PaginationProps = {
  page: number
  totalPages: number
  total: number
  shown: number
  noun: string
  onPage: (page: number) => void
}

export function Pagination({ page, totalPages, total, shown, noun, onPage }: PaginationProps) {
  return <div className="pagination">
    <span>Hiển thị <strong>{shown}</strong> trong tổng số <strong>{total}</strong> {noun}</span>
    <div>
      <button type="button" aria-label="Trang trước" disabled={page <= 1} onClick={() => onPage(page - 1)}>‹</button>
      {pageNumbers(page, totalPages).map((p, i) => p === '…'
        ? <span key={`gap-${i}`} className="pagination-gap">…</span>
        : <button type="button" key={p} className={page === p ? 'active' : ''} aria-current={page === p ? 'page' : undefined} onClick={() => onPage(p)}>{p}</button>)}
      <button type="button" aria-label="Trang sau" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>›</button>
    </div>
  </div>
}
