import { useCallback, useEffect, useReducer, useRef, type Dispatch, type SetStateAction } from 'react'
import { api, ApiError } from './api'
import { merge3 } from './merge'

/**
 * Dữ liệu dùng chung của giao diện, đồng bộ với backend qua API /api/data/{collection}.
 * - loadAll(): sau khi đăng nhập, tải mọi collection mà vai trò được phép xem.
 * - usePersistentState(): giống useState, mỗi thay đổi được lưu lên server (kèm If-Match để không ghi đè dữ liệu người khác).
 * - Nếu server báo 409 (người khác vừa sửa), tự gộp thay đổi theo id rồi lưu lại.
 * - Cứ 15 giây kiểm tra phiên bản trên server và tải lại collection nào đã đổi.
 * Không còn dữ liệu mẫu viết cứng trong giao diện: dữ liệu ban đầu do backend nạp (thư mục Seed).
 */

export type SessionInfo = { id: string; username: string; name: string; initials: string; role: string; roleLabel: string; email: string; phone: string; description?: string; createdAt?: string; status?: string }

const cache: Record<string, unknown> = {}
const base: Record<string, unknown> = {}        // giá trị server ở lần đồng bộ gần nhất
const versions: Record<string, string> = {}
const listeners = new Map<string, Set<() => void>>()
const timers = new Map<string, number>()
const inflight = new Set<string>()
const dirty = new Set<string>()
const errorListeners = new Set<(message: string) => void>()
let session: SessionInfo | null = null
let poller: number | undefined
let generation = 0

export function setSession(user: SessionInfo | null) { session = user }
export function currentSession(): SessionInfo | null { return session }
/** Tên người đang đăng nhập (ghi vào chứng từ). Nhật ký trên server lấy người thao tác từ token. */
export function currentActor(): string { return session?.name || 'Không rõ' }

/** Đăng ký nhận thông báo lỗi đồng bộ (vd: không có quyền ghi). */
export function onSyncError(listener: (message: string) => void) {
  errorListeners.add(listener)
  return () => { errorListeners.delete(listener) }
}
const emitError = (message: string) => errorListeners.forEach(l => l(message))

function notify(collection: string) {
  listeners.get(collection)?.forEach(l => l())
}

export function subscribe(collection: string, listener: () => void) {
  if (!listeners.has(collection)) listeners.set(collection, new Set())
  listeners.get(collection)!.add(listener)
  return () => { listeners.get(collection)?.delete(listener) }
}

/** Tải toàn bộ dữ liệu được phép xem (gọi sau khi đăng nhập). */
export async function loadAll(): Promise<void> {
  const res = await api<{ data: Record<string, unknown>; versions: Record<string, string> }>('/data')
  clearData()
  for (const [name, value] of Object.entries(res.data)) { cache[name] = value; base[name] = value }
  Object.assign(versions, res.versions)
  Object.keys(cache).forEach(notify)
  startPolling()
}

/** Xóa dữ liệu trong bộ nhớ (khi đăng xuất). */
export function clearData() {
  generation++
  window.clearInterval(poller)
  timers.forEach(t => window.clearTimeout(t))
  for (const store of [cache, base, versions]) for (const k of Object.keys(store)) delete (store as Record<string, unknown>)[k]
  timers.clear(); inflight.clear(); dirty.clear()
}

/** Có thay đổi chưa lưu xong lên server không (đang chờ gửi hoặc đang gửi). */
export function hasPendingChanges(): boolean { return dirty.size > 0 || inflight.size > 0 }

/** Gửi ngay mọi thay đổi đang chờ (không đợi hết thời gian gộp 0,4 giây). */
export function flushPending() {
  for (const name of [...timers.keys()]) { window.clearTimeout(timers.get(name)); timers.delete(name); void flush(name) }
}

if (typeof window !== 'undefined') {
  // Ẩn tab / chuyển app / đóng trang: lưu ngay các thay đổi vừa sửa
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPending() })
  window.addEventListener('pagehide', flushPending)
  // Còn thay đổi chưa lưu xong: trình duyệt hỏi lại trước khi rời trang
  window.addEventListener('beforeunload', event => {
    if (!hasPendingChanges()) return
    flushPending()
    event.preventDefault()
    event.returnValue = ''
  })
}

function schedule(collection: string, delay = 400) {
  dirty.add(collection)
  window.clearTimeout(timers.get(collection))
  timers.set(collection, window.setTimeout(() => { timers.delete(collection); void flush(collection) }, delay))
}

async function flush(collection: string) {
  if (inflight.has(collection)) { schedule(collection, 300); return }
  const gen = generation
  inflight.add(collection)
  dirty.delete(collection)
  const value = cache[collection]
  try {
    const headers: Record<string, string> = versions[collection] ? { 'If-Match': `"${versions[collection]}"` } : {}
    const res = await api<{ version: string }>(`/data/${collection}`, { method: 'PUT', body: value, headers })
    if (gen !== generation) return
    versions[collection] = res.version
    base[collection] = value
  } catch (reason) {
    if (gen !== generation) return
    if (reason instanceof ApiError && reason.status === 409) {
      // Người khác vừa lưu: tải bản mới nhất, gộp thay đổi của mình rồi lưu lại
      const fresh = await api<{ data: unknown; etag?: string }>(`/data/${collection}`, { raw: true })
      if (gen !== generation) return
      const merged = merge3(base[collection], cache[collection], fresh.data)
      base[collection] = fresh.data
      versions[collection] = fresh.etag || ''
      cache[collection] = merged
      notify(collection)
      schedule(collection, 0)
    } else if (reason instanceof ApiError && (reason.status === 403 || reason.status === 400)) {
      cache[collection] = base[collection]
      notify(collection)
      emitError(reason.message)
    } else if (reason instanceof ApiError && reason.status === 401) {
      // App tự chuyển về màn hình đăng nhập
    } else {
      emitError('Mất kết nối máy chủ, thay đổi sẽ được lưu lại khi có mạng.')
      schedule(collection, 5000)
    }
  } finally {
    inflight.delete(collection)
  }
}

function startPolling() {
  window.clearInterval(poller)
  poller = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshChanged() }, 15000)
}

/** Tải lại các collection đã được người khác thay đổi. */
export async function refreshChanged(): Promise<void> {
  const gen = generation
  let remote: Record<string, string>
  try { remote = await api<Record<string, string>>('/data/versions') } catch { return }
  for (const [name, version] of Object.entries(remote)) {
    if (gen !== generation) return
    if (versions[name] === version || dirty.has(name) || inflight.has(name)) continue
    try {
      const fresh = await api<{ data: unknown; etag?: string }>(`/data/${name}`, { raw: true })
      if (gen !== generation || dirty.has(name) || inflight.has(name)) continue
      cache[name] = fresh.data; base[name] = fresh.data; versions[name] = fresh.etag || version
      notify(name)
    } catch { /* thử lại ở lần sau */ }
  }
}

/** Tải lại ngay một số collection (vd: sau khi đặt hàng qua API riêng). */
export async function reload(...names: string[]): Promise<void> {
  const gen = generation
  // Chỉ tải lại collection đã được phép xem (đã có trong lần tải đầu), tránh lỗi 403
  await Promise.all(names.filter(name => name in versions).map(async name => {
    try {
      const fresh = await api<{ data: unknown; etag?: string }>(`/data/${name}`, { raw: true })
      if (gen !== generation) return
      cache[name] = fresh.data; base[name] = fresh.data; versions[name] = fresh.etag || ''
      notify(name)
    } catch { /* bỏ qua */ }
  }))
}

/** Đọc dữ liệu mới nhất của một collection (dùng trong xử lý sự kiện, ngoài React). */
export function readCollection<T>(collection: string, fallback: T): T {
  return collection in cache ? (cache[collection] as T) : fallback
}

export function persistCollection(collection: string, value: unknown) {
  cache[collection] = value
  notify(collection)
  schedule(collection)
}

export function usePersistentState<T>(collection: string, fallback: T): [T, Dispatch<SetStateAction<T>>] {
  const [, rerender] = useReducer((x: number) => x + 1, 0)
  const stableFallback = useRef(fallback).current
  useEffect(() => subscribe(collection, rerender), [collection])
  const value = (collection in cache ? cache[collection] : stableFallback) as T
  const setValue = useCallback((next: SetStateAction<T>) => {
    const prev = (collection in cache ? cache[collection] : stableFallback) as T
    const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next
    persistCollection(collection, resolved)
  }, [collection, stableFallback])
  return [value, setValue]
}

/** Chỉ đọc một collection, tự cập nhật khi dữ liệu thay đổi. */
export function useCollection<T>(collection: string, fallback: T): T {
  return usePersistentState<T>(collection, fallback)[0]
}

export type AuditRow = {
  id: number; at: string; actor: string; action: string; collection: string
  entityId?: string | null; summary?: string | null; oldValue?: string | null; newValue?: string | null
}

export async function fetchAudit(limit = 300, collection = '', entityId = ''): Promise<AuditRow[]> {
  const q = new URLSearchParams({ limit: String(limit) })
  if (collection) q.set('collection', collection)
  if (entityId) q.set('entityId', entityId)
  return api<AuditRow[]>(`/audit?${q}`)
}
