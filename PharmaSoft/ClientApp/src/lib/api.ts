/**
 * Gọi API backend ASP.NET Core kèm token đăng nhập.
 * - Token lưu ở localStorage khi chọn "Ghi nhớ đăng nhập", ngược lại ở sessionStorage (mất khi đóng tab).
 * - Server trả 401 (token hết hạn / tài khoản bị khóa) -> tự đăng xuất về màn hình đăng nhập.
 */

const TOKEN_KEY = 'pharmasoft-token'

export class ApiError extends Error {
  constructor(public status: number, message: string, public data?: any) { super(message) }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY)
}

/** Thay token đang dùng bằng token mới (server cấp lại sau khi đổi mật khẩu / đăng xuất thiết bị khác), giữ nguyên nơi lưu. */
export function replaceToken(token: string | undefined | null) {
  if (!token) return
  if (localStorage.getItem(TOKEN_KEY)) localStorage.setItem(TOKEN_KEY, token)
  else sessionStorage.setItem(TOKEN_KEY, token)
}

export function setToken(token: string | null, remember = false) {
  localStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(TOKEN_KEY)
  if (token) (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token)
}

let onUnauthorized: (() => void) | null = null
/** App đăng ký hàm xử lý khi phiên đăng nhập hết hạn. */
export function setUnauthorizedHandler(handler: (() => void) | null) { onUnauthorized = handler }

export type ApiOptions = { method?: string; body?: unknown; headers?: Record<string, string>; raw?: boolean }

export async function api<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...options.headers }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method: options.method || (options.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'Không kết nối được máy chủ. Vui lòng kiểm tra mạng hoặc khởi động backend.')
  }
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) {
    if (res.status === 401 && token && !path.startsWith('/auth/login')) onUnauthorized?.()
    throw new ApiError(res.status, (data && typeof data === 'object' && data.error) || `Lỗi máy chủ (${res.status})`, data)
  }
  if (options.raw) return { data, etag: res.headers.get('ETag')?.replace(/"/g, '') } as T
  return data as T
}

export const errorMessage = (reason: unknown, fallback = 'Đã có lỗi xảy ra.') =>
  reason instanceof Error ? reason.message : fallback
