/**
 * Gộp thay đổi khi hai người cùng sửa một collection (dùng khi server trả 409).
 * Tách riêng, không phụ thuộc React, để kiểm thử được bằng node --test.
 */

/** Khóa nhận diện một dòng dữ liệu để gộp thay đổi (id, mã khuyến mãi, số lô...). */
export function keyOf(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null
  const o = item as Record<string, unknown>
  const parts = [o.id, o.code, o.batch, o.number].filter(v => v !== undefined && v !== null && v !== '')
  return parts.length ? parts.map(String).join('|') : null
}

/**
 * Gộp 3 chiều: áp các thay đổi của mình (so với bản gốc) lên bản mới nhất của server.
 * Chỉ áp dụng cho danh sách có khóa riêng; trường hợp khác giữ thay đổi của mình.
 */
export function merge3(baseValue: unknown, local: unknown, server: unknown): unknown {
  if (!Array.isArray(baseValue) || !Array.isArray(local) || !Array.isArray(server)) return local
  const toMap = (list: unknown[]) => {
    const map = new Map<string, unknown>()
    for (const item of list) { const k = keyOf(item); if (k === null || map.has(k)) return null; map.set(k, item) }
    return map
  }
  const b = toMap(baseValue), l = toMap(local), s = toMap(server)
  if (!b || !l || !s) return local
  const result = new Map(s)
  for (const k of b.keys()) if (!l.has(k)) result.delete(k)                                   // mình đã xóa
  for (const [k, v] of l) { const old = b.get(k); if (old === undefined || JSON.stringify(old) !== JSON.stringify(v)) result.set(k, v) } // mình thêm/sửa
  const ordered: unknown[] = []
  const used = new Set<string>()
  for (const [k, v] of s) if (!b.has(k) && !l.has(k) && result.has(k)) { ordered.push(v); used.add(k) } // người khác vừa thêm: lên đầu
  for (const k of l.keys()) if (result.has(k) && !used.has(k)) { ordered.push(result.get(k)); used.add(k) }
  for (const [k, v] of result) if (!used.has(k)) ordered.push(v)
  return ordered
}
