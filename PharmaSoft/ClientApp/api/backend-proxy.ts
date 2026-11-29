/**
 * Vercel Edge Function: chuyển tiếp /api/* và /api-docs/* từ Vercel sang backend ASP.NET Core trên VPS.
 *
 * Biến môi trường cần khai báo trên Vercel (Project → Settings → Environment Variables):
 *   BACKEND_URL  Địa chỉ backend, ví dụ https://api.ten-mien.vn hoặc http://123.45.67.89 (không có dấu / ở cuối)
 *   PROXY_KEY    (khuyến nghị) chuỗi bí mật, trùng với Proxy__Key trên VPS, để backend tin IP thật của người dùng
 *
 * Trình duyệt chỉ gọi tên miền Vercel nên không cần cấu hình CORS; token đăng nhập đi kèm header Authorization.
 */
export const config = { runtime: 'edge' }

/** Header không chuyển tiếp: do trình duyệt/Vercel đặt cho riêng chặng này. */
const DROP_REQUEST_HEADERS = ['host', 'connection', 'content-length', 'accept-encoding', 'x-pharmasoft-client-ip', 'x-pharmasoft-proxy-key']
/** fetch đã tự giải nén nội dung, nên bỏ các header mô tả nội dung đã nén. */
const DROP_RESPONSE_HEADERS = ['content-encoding', 'content-length', 'transfer-encoding', 'connection']

const json = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })

export default async function handler(request: Request): Promise<Response> {
  const backend = (process.env.BACKEND_URL || '').trim().replace(/\/+$/, '')
  if (!backend) return json(500, 'Chưa cấu hình BACKEND_URL trên Vercel (địa chỉ backend PHARMASOFT).')

  const url = new URL(request.url)
  const target = (url.searchParams.get('__target') || '').replace(/^\/+/, '')
  url.searchParams.delete('__target')
  // Chỉ cho phép chuyển tiếp đúng hai nhóm đường dẫn của backend
  if (!/^(api|api-docs)(\/|$)/.test(target) || target.includes('..')) return json(404, 'Không tìm thấy.')
  const query = url.searchParams.toString()
  const destination = `${backend}/${target}${query ? `?${query}` : ''}`

  const headers = new Headers(request.headers)
  for (const name of DROP_REQUEST_HEADERS) headers.delete(name)
  const clientIp = (request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
  headers.set('x-forwarded-proto', 'https')
  headers.set('x-forwarded-host', url.host)
  if (process.env.PROXY_KEY && clientIp) {
    headers.set('x-pharmasoft-client-ip', clientIp)
    headers.set('x-pharmasoft-proxy-key', process.env.PROXY_KEY)
  }

  const init: RequestInit = { method: request.method, headers, redirect: 'manual' }
  if (request.method !== 'GET' && request.method !== 'HEAD') init.body = await request.arrayBuffer()

  let response: Response
  try {
    response = await fetch(destination, init)
  } catch {
    return json(502, 'Không kết nối được máy chủ PHARMASOFT. Kiểm tra BACKEND_URL và trạng thái VPS.')
  }

  const out = new Headers(response.headers)
  for (const name of DROP_RESPONSE_HEADERS) out.delete(name)
  // Backend chuyển hướng (vd: /api-docs → /api-docs/index.html) thì giữ người dùng ở tên miền Vercel
  const location = out.get('location')
  if (location?.startsWith(backend)) out.set('location', location.slice(backend.length) || '/')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: out })
}
