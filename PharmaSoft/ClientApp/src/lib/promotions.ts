/**
 * Khuyến mãi dùng chung cho POS, cửa hàng online và màn hình Khuyến mãi.
 * Quy tắc tính tiền giảm nằm duy nhất trên server (PromotionEngine); giao diện gọi API để kiểm tra mã,
 * nên số tiền hiển thị luôn khớp với số tiền thực khi thanh toán.
 */
import { api, errorMessage } from './api'
import { todayISO, vnToISO } from './today'

export type Promotion = {
  code: string; name: string; start: string; end: string; type: string; value: number; minimum: number; maximum: number
  /** Toàn bộ đơn hàng | Danh mục <tên> | Thuốc được chọn | Khách hàng mới */
  applies: string
  /** Mã thuốc được áp dụng khi applies = "Thuốc được chọn" */
  productIds?: string[]
  limit: number; used: number
  /** Số lần mỗi khách được dùng (0 = không giới hạn) */
  perCustomer?: number
  status: string
}

export const APPLIES_WHOLE = 'Toàn bộ đơn hàng'
export const APPLIES_NEW_CUSTOMER = 'Khách hàng mới'
export const APPLIES_PRODUCTS = 'Thuốc được chọn'
export const CATEGORY_PREFIX = 'Danh mục '

/** Trạng thái thực tế theo ngày hiện tại và số lượt đã dùng (giống server). */
export function effectiveStatus(promotion: Promotion, today = todayISO()): string {
  if (promotion.status === 'Tạm dừng') return 'Tạm dừng'
  const end = vnToISO(promotion.end), start = vnToISO(promotion.start)
  if ((end && end < today) || (promotion.limit > 0 && promotion.used >= promotion.limit)) return 'Đã kết thúc'
  if (start && start > today) return 'Chưa bắt đầu'
  return promotion.status === 'Đã kết thúc' ? 'Đã kết thúc' : 'Đang hoạt động'
}

const money = (v: number) => `${Math.round(v).toLocaleString('vi-VN')} VNĐ`

/** Mô tả ngắn của mã, vd "Giảm 10%, tối đa 100.000 VNĐ cho đơn từ 300.000 VNĐ" */
export function promotionLabel(p: Pick<Promotion, 'type' | 'value' | 'maximum' | 'minimum'>): string {
  const percent = p.type === 'Theo phần trăm'
  let label = percent ? `Giảm ${p.value}%` : `Giảm ${money(p.value)}`
  if (percent && p.maximum > 0) label += `, tối đa ${money(p.maximum)}`
  if (p.minimum > 0) label += ` cho đơn từ ${money(p.minimum)}`
  return label
}

export type PromotionCheck = { ok: boolean; code: string; amount: number; eligibleAmount: number; label: string; message: string }

/** Kiểm tra mã cho giỏ hàng trên server (không trừ lượt dùng). customerId: mã khách POS (nhân viên); khách hàng tự dùng tài khoản. */
export async function checkPromotion(code: string, items: { productId: string; quantity: number }[], customerId?: string | null): Promise<PromotionCheck> {
  try {
    return await api<PromotionCheck>('/promotions/check', { body: { code, items, customerId: customerId || null } })
  } catch (reason) {
    return { ok: false, code: code.trim().toUpperCase(), amount: 0, eligibleAmount: 0, label: '', message: errorMessage(reason, 'Không kiểm tra được mã khuyến mãi') }
  }
}

export type AvailablePromotion = { code: string; name: string; end: string; label: string; applies: string; products: string[]; perCustomer: number; remaining: number | null }

/** Các mã đang hoạt động (cho khách hàng chọn khi đặt hàng). */
export function fetchAvailablePromotions(): Promise<AvailablePromotion[]> {
  return api<AvailablePromotion[]>('/promotions/available')
}
