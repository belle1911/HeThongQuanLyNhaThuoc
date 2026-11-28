/**
 * Kiểu dữ liệu tài khoản. Danh sách tài khoản, vai trò, menu được phép truy cập
 * đều do backend trả về (/api/auth/login, /api/auth/me) — không còn viết cứng ở giao diện.
 */
export type RoleKey = 'admin' | 'manager' | 'pharmacist' | 'cashier' | 'warehouse' | 'doctor' | 'customer'

export type SessionUser = {
  id: string; username: string; name: string; initials: string; role: RoleKey; roleLabel: string
  email: string; phone: string; description: string; createdAt?: string; status?: 'active' | 'locked'
  lastLoginAt?: string | null
  phoneVerified?: boolean
  /** Ảnh đại diện (data URL) */
  avatar?: string | null
  /** Menu được phép truy cập (backend quyết định theo vai trò) */
  menus: string[]
  /** Trang mở đầu tiên sau khi đăng nhập */
  home: string
}

export const roleIcon = (role: string) =>
  role === 'admin' ? 'shield' : role === 'manager' ? 'store' : role === 'pharmacist' || role === 'doctor' ? 'doctor' : role === 'cashier' ? 'cart' : role === 'warehouse' ? 'archive' : 'customers'
