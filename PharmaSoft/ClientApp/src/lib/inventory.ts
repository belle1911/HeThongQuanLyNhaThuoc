/** Tỷ lệ tồn kho theo từng kho (phần trăm nguyên, tổng đúng 100 — chia theo phần dư lớn nhất), xếp giảm dần. */
export function warehouseShares(stock: { warehouse: string; quantity: number }[]): { name: string; quantity: number; pct: number }[] {
  const totals = new Map<string, number>()
  for (const s of stock) totals.set(s.warehouse, (totals.get(s.warehouse) || 0) + Math.max(0, s.quantity))
  const sum = [...totals.values()].reduce((a, b) => a + b, 0)
  if (!sum) return []
  const rows = [...totals].map(([name, quantity]) => {
    const exact = quantity * 100 / sum
    return { name, quantity, pct: Math.floor(exact), rest: exact - Math.floor(exact) }
  })
  let missing = 100 - rows.reduce((a, b) => a + b.pct, 0)
  for (const r of [...rows].sort((a, b) => b.rest - a.rest)) { if (missing <= 0) break; r.pct++; missing-- }
  return rows.sort((a, b) => b.quantity - a.quantity).map(({ name, quantity, pct }) => ({ name, quantity, pct }))
}
