/**
 * paging.ts — Phân trang dùng chung cho mọi bảng danh sách (thuần, không phụ thuộc React).
 * STT của dòng thứ i trong trang = start + i + 1.
 */

export const PAGE_SIZE = 10

export interface PageResult<T> {
  page: number
  totalPages: number
  items: T[]
  start: number
}

/** Cắt đúng trang; trang ngoài khoảng được kẹp về [1, totalPages]. */
export function paginate<T>(rows: T[], page: number, pageSize: number = PAGE_SIZE): PageResult<T> {
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize))
  const current = Math.min(Math.max(1, Math.floor(page) || 1), totalPages)
  const start = (current - 1) * pageSize
  return { page: current, totalPages, items: rows.slice(start, start + pageSize), start }
}

/** Danh sách nút trang; nhiều hơn 7 trang thì rút gọn bằng "…". */
export function pageNumbers(current: number, total: number): (number | '…')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages = new Set<number>([1, total, current - 1, current, current + 1])
  const sorted = [...pages].filter(p => p >= 1 && p <= total).sort((a, b) => a - b)
  const out: (number | '…')[] = []
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push('…')
    out.push(p)
  })
  return out
}
